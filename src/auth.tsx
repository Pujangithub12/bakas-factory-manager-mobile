import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import { api, OfflineError } from "./api";
import { kvGet, kvSet, useData } from "./store";
import { configureSync, startAutoSync, syncNow } from "./sync";
import { locationSignedIn } from "./location";
import { hasRole } from "./rules";
import { HOUR, SESSION_HOURS } from "./time";
import { withSameAs } from "./roles";
import { SECURE, assertNotLocked, checkPin, hashPin, pinFailed, pinOk } from "./pinvault";
import { pickMode, modesOf } from "./modes";

export type Session = { person: { id: string; full_name: string }; token: string; roles: string[] };
// `hash` is a bcrypt hash of the PIN. Older installs stored a salted SHA-256 (with `salt`): still read, and upgraded on the next good PIN.
type Known = { name: string; hash: string; token: string; roles: string[]; salt?: string };
export type PersonOption = { id: string; full_name: string; role?: string | null; roles?: string[] };

/**
 * The sign-in that is open now, kept in secure storage so it survives the app being closed or the phone stopping it.
 * It lasts SESSION_HOURS from the moment the PIN was entered; after that the person is signed out and asked again.
 */
const OPEN_KEY = "open_session";
type OpenSession = Session & { at: number };
const SESSION_MS = SESSION_HOURS * HOUR;
/** Still inside the 8 hours? A clock that went backwards counts as expired. */
const stillOpen = (at: number) => {
  const age = Date.now() - at;
  return age >= 0 && age < SESSION_MS;
};
async function readOpen(): Promise<OpenSession | null> {
  try {
    const v = await SecureStore.getItemAsync(OPEN_KEY, SECURE);
    return v ? (JSON.parse(v) as OpenSession) : null;
  } catch {
    return null;
  }
}
const saveOpen = (s: OpenSession) => SecureStore.setItemAsync(OPEN_KEY, JSON.stringify(s), SECURE).catch(() => {});
const clearOpen = () => SecureStore.deleteItemAsync(OPEN_KEY, SECURE).catch(() => {});

const knownKey = (id: string) => `known_${id}`;
const readKnown = async (id: string): Promise<Known | null> => {
  try {
    const v = await SecureStore.getItemAsync(knownKey(id), SECURE);
    return v ? (JSON.parse(v) as Known) : null;
  } catch {
    return null;
  }
};
const writeKnown = (id: string, k: Known) => SecureStore.setItemAsync(knownKey(id), JSON.stringify(k), SECURE);
/** Is this the PIN kept on this phone? Upgrades an old SHA-256 entry to bcrypt when it matches. */
async function pinMatches(id: string, k: Known, pin: string): Promise<boolean> {
  if (!k.salt) return checkPin(pin, k.hash);
  const old = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${k.salt}:${pin}`);
  if (old !== k.hash) return false;
  await writeKnown(id, { name: k.name, token: k.token, roles: k.roles, hash: await hashPin(pin) }).catch(() => {});
  return true;
}

/** Names for the sign-in screen. Falls back to the last list when there is no signal. */
export async function loadPeople(): Promise<{ people: PersonOption[]; offline: boolean }> {
  try {
    const people = await api<PersonOption[]>("/auth/people", { timeoutMs: 8000 });
    await kvSet("people", JSON.stringify(people));
    return { people, offline: false };
  } catch (e) {
    if (!(e instanceof OfflineError)) throw e;
    return { people: JSON.parse((await kvGet("people")) ?? "[]"), offline: true };
  }
}

/** The lists saved by the last successful load, so the sign-in screen can open at once and refresh behind it. */
export async function cachedSignIn(): Promise<{ roles: RoleCount[]; people: PersonOption[] } | null> {
  try {
    const roles = JSON.parse((await kvGet("roles")) ?? "null");
    if (!Array.isArray(roles) || roles.length === 0) return null;
    return { roles, people: JSON.parse((await kvGet("people")) ?? "[]") };
  } catch {
    return null;
  }
}

/** Is this a new install with no Owner yet? Null when there is no signal to ask. */
export async function loadStatus(): Promise<{ setup_needed: boolean; pin_length: number } | null> {
  try {
    return await api<{ setup_needed: boolean; pin_length: number }>("/auth/status", { timeoutMs: 8000 });
  } catch (e) {
    if (!(e instanceof OfflineError)) throw e;
    return null;
  }
}

export type RoleCount = { role: string; count: number };
/** The roles for the sign-in page. Falls back to the last list when there is no signal. */
export async function loadRoles(): Promise<{ roles: RoleCount[]; offline: boolean }> {
  try {
    const r = await api<{ roles: RoleCount[] }>("/auth/roles", { timeoutMs: 8000 });
    await kvSet("roles", JSON.stringify(r.roles));
    return { roles: r.roles, offline: false };
  } catch (e) {
    if (!(e instanceof OfflineError)) throw e;
    return { roles: JSON.parse((await kvGet("roles")) ?? "[]"), offline: true };
  }
}

type KnownEntry = { id: string; name: string; roles: string[] };
const readIndex = async (): Promise<KnownEntry[]> => JSON.parse((await kvGet("known_index")) ?? "[]");
/** Has someone with this role signed in on this phone before (so offline sign-in can work)? */
export async function roleKnownOnDevice(role: string) {
  return (await readIndex()).some((k) => k.roles.includes(role));
}

export async function isKnownOnDevice(id: string) {
  return !!(await readKnown(id));
}

type Ctx = {
  session: Session | null;
  roles: string[];
  /** `role` is the card the person tapped on the sign-in screen: the role they start out working as. */
  signIn: (person: PersonOption, pin: string, role?: string) => Promise<void>;
  /** Sign in as a role with a PIN: the person is the one holding that role whose PIN it is. */
  signInRole: (role: string, pin: string) => Promise<void>;
  /** First run: create the one Owner and sign in. */
  setupOwner: (fullName: string, pin: string, email?: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** The role whose tabs are showing, the roles to choose from, and a way to switch. */
  activeRole: string;
  modes: string[];
  setActiveRole: (role: string) => void;
};
const AuthCtx = createContext<Ctx>(null as unknown as Ctx);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const D = useData();

  /** When the open sign-in began (ms), and whether it was picked up again on opening the app rather than a new PIN. */
  const startedAt = useRef(0);
  const restored = useRef(false);

  useEffect(() => {
    // A sign-in lasts SESSION_HOURS. Opening the app inside that time carries on as the same person;
    // after it, nobody is signed in and the PIN is asked. (Offline sign-in still works for people who
    // have signed in on this phone before: it checks the PIN against what is stored here.)
    (async () => {
      const o = await readOpen();
      if (o && o.person?.id && o.token && stillOpen(o.at)) {
        startedAt.current = o.at;
        restored.current = true;
        await kvSet("current_person", o.person.id);
        setPreferred((await kvGet(`active_role_${o.person.id}`).catch(() => null)) || null);
        setSession({ person: o.person, token: o.token, roles: o.roles });
      } else {
        await clearOpen();
        await kvSet("current_person", "");
      }
      setReady(true);
    })();
  }, []);

  /** Open a sign-in that has just been checked: the 8 hours start now. */
  const open = useCallback((s: Session) => {
    startedAt.current = Date.now();
    restored.current = false;
    void saveOpen({ ...s, at: startedAt.current });
    setSession(s);
  }, []);

  // What this person may do now: their roles from the latest sync, plus the engineer
  // screens while they are in charge of the shift.
  const roles = useMemo(() => {
    if (!session) return [];
    const local = (D.person_role ?? []).filter((r) => r.person_id === session.person.id).map((r) => r.role as string);
    const r = local.length ? local : session.roles;
    const now = Date.now();
    const inCharge = (D.shift_in_charge ?? []).some((s) => s.person_id === session.person.id && now - new Date(s.shift_start).getTime() < 12 * HOUR && new Date(s.shift_start).getTime() <= now);
    // A Supervisor already has those screens, under the name Supervisor.
    return inCharge && !r.includes("Engineer") && !r.includes("Supervisor") ? [...r, "Engineer"] : r;
  }, [session, D.person_role, D.shift_in_charge]);
  // What they may do: a Supervisor gets every Engineer right too. (modes below use the roles as they are, so a Supervisor
  // works as "Supervisor", not as "Engineer".)
  const rights = useMemo(() => withSameAs(roles), [roles]);

  // The role this person is working as. Chosen at sign-in, remembered per person on this phone.
  const [preferred, setPreferred] = useState<string | null>(null);
  const modes = useMemo(() => modesOf(roles), [roles]);
  const activeRole = pickMode(roles, preferred);

  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const setActiveRole = useCallback((role: string) => {
    setPreferred(role);
    const id = sessionRef.current?.person.id;
    if (id) kvSet(`active_role_${id}`, role).catch(() => {});
  }, []);

  useEffect(() => {
    configureSync(() => {
      const s = sessionRef.current;
      return s ? { token: s.token, days: hasRole(rolesRef.current, "Owner", "Manager") ? 30 : 3, personId: s.person.id } : null;
    });
    // A new sign-in with the PIN: note where the phone is. Not when the app reopens inside the 8 hours.
    if (restored.current) restored.current = false;
    else void locationSignedIn(session?.person.id ?? null);
    if (!session) return;
    return startAutoSync();
  }, [session?.person.id]);

  type Login = { token: string; person: Session["person"]; roles: string[] };
  /** Start out working as the role that was tapped at sign-in, or as the one used last on this phone. */
  const choose = useCallback(async (id: string, role?: string) => {
    if (role) {
      setPreferred(role);
      await kvSet(`active_role_${id}`, role).catch(() => {});
    } else {
      setPreferred((await kvGet(`active_role_${id}`).catch(() => null)) || null);
    }
  }, []);
  /** Remember this sign-in (so the same person can sign in offline here later) and open the session. */
  const startSession = useCallback(async (r: Login, pin: string, role?: string) => {
    await kvSet("current_person", r.person.id);
    await choose(r.person.id, role);
    open({ person: r.person, token: r.token, roles: r.roles });
    // The server has already checked the PIN. Keep a hash of it and the token in secure storage for signing in with no signal.
    // This waits a moment so the first screens draw first. If it fails, offline sign-in just waits for the next online one.
    setTimeout(() => void (async () => {
      await writeKnown(r.person.id, { name: r.person.full_name, hash: await hashPin(pin), token: r.token, roles: r.roles });
      const index = (await readIndex()).filter((x) => x.id !== r.person.id);
      await kvSet("known_index", JSON.stringify([...index, { id: r.person.id, name: r.person.full_name, roles: r.roles }]));
      await pinOk(`p_${r.person.id}`);
    })().catch(() => {}), 1500);
  }, [choose, open]);

  const setupOwner = useCallback(async (fullName: string, pin: string, email?: string) => {
    const r = await api<Login>("/auth/setup", { body: { full_name: fullName, pin, ...(email ? { email } : {}) } });
    await startSession(r, pin, "Owner");
  }, [startSession]);

  const signInRole = useCallback(async (role: string, pin: string) => {
    try {
      const r = await api<Login>("/auth/login", { body: { role, pin } });
      await startSession(r, pin, role);
      return;
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
    }
    // No signal: only people who signed in on this phone before can get in, checked against what is stored here.
    const candidates = (await readIndex()).filter((k) => k.roles.includes(role));
    if (candidates.length === 0) throw new Error("No signal. Sign in once with signal before using this phone offline.");
    await assertNotLocked(`r_${role}`);
    for (const c of candidates) {
      const known = await readKnown(c.id);
      if (known && (await pinMatches(c.id, known, pin))) {
        await pinOk(`r_${role}`);
        await kvSet("current_person", c.id);
        await choose(c.id, role);
        open({ person: { id: c.id, full_name: known.name }, token: known.token, roles: known.roles });
        return;
      }
    }
    await pinFailed(`r_${role}`);
    throw new Error("Wrong PIN");
  }, [startSession, choose, open]);

  const signIn = useCallback(async (person: PersonOption, pin: string, role?: string) => {
    const known = await readKnown(person.id);
    let s: Session;
    try {
      const r = await api<Login>("/auth/login", { body: { person_id: person.id, pin } });
      await startSession(r, pin, role);
      return;
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      // No signal: allowed only if this person has signed in on this phone before.
      if (!known) throw new Error("No signal. Sign in once with signal before using this phone offline.");
      await assertNotLocked(`p_${person.id}`);
      if (!(await pinMatches(person.id, known, pin))) {
        await pinFailed(`p_${person.id}`);
        throw new Error("Wrong PIN");
      }
      await pinOk(`p_${person.id}`);
      s ={ person: { id: person.id, full_name: known.name }, token: known.token, roles: known.roles };
    }
    await kvSet("current_person", person.id);
    await choose(person.id, role);
    open(s);
  }, [startSession, choose, open]);

  const signOut = useCallback(async () => {
    await clearOpen();
    await kvSet("current_person", "");
    setPreferred(null);
    setSession(null);
  }, []);

  // Sign out on its own once the 8 hours are up: checked every minute and whenever the app comes back to the screen
  // (timers do not run while the phone has the app in the background).
  useEffect(() => {
    if (!session) return;
    let done = false;
    const check = () => {
      if (done || stillOpen(startedAt.current)) return;
      done = true;
      void (async () => {
        // Try to send waiting entries first. Any that cannot go stay on the phone until this person signs in again.
        await Promise.race([syncNow().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);
        await signOut();
        Alert.alert("Signed out", `You were signed in for ${SESSION_HOURS} hours. Enter your PIN to carry on.`);
      })();
    };
    check();
    const timer = setInterval(check, 60_000);
    const sub = AppState.addEventListener("change", (st) => st === "active" && check());
    return () => {
      done = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [session?.person.id, signOut]);

  if (!ready) return null;
  return <AuthCtx.Provider value={{ session, roles: rights, signIn, signInRole, setupOwner, signOut, activeRole, modes, setActiveRole }}>{children}</AuthCtx.Provider>;
}

export { syncNow };
