import React, { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Screen, Sub, Card, T, Text, Badge, Row, Btn, Chips, C, F, SectionTitle, say, confirm, ScreenHeader, IconTile, Avatar, initialsOf, Icon, type IconName } from "../ui";
import { useAuth } from "../auth";
import { clearRejected, pendingOps, rejectedList, useData, useOutboxCounts, type Rejected } from "../store";
import { syncNow, useSyncState } from "../sync";
import { fmtDateTime, fmtTime, shiftWindow } from "../time";
import { getServerUrl } from "../api";
import { attendanceAccess, canRun, hasRole, itemName, machineAlerts, num, onSiteMap, personName, PR_TONE, prText, toolsOut } from "../rules";
import { roleInfo } from "../roles";
import { isEngineerMode } from "../modes";

type Tile = { title: string; sub: string; screen: string; icon: IconName; roles: string[] | "all"; badge?: () => { text: string; tone: "bad" | "warn" | "info" } | null };

/** The screens this person's roles open. */
function useTiles(): Tile[] {
  const { roles } = useAuth();
  const D = useData();

  const openJobs = D.maintenance_job.filter((j) => !j.fixed_at).length;
  const newWorkers = D.person.filter((p) => p.active && !p.checked && onSiteMap(D).has(p.id)).length;
  const alerts = D.machine.reduce((n, m) => n + machineAlerts(D, m).filter((a) => a.tone === "bad").length, 0);

  const tiles: Tile[] = [
    { title: "Gate register", sub: "Check people in and out", screen: "Gate", icon: "log-in-outline", roles: ["Security", "Owner", "Manager", "Engineer"] },
    { title: "Shift & crew", sub: "In charge, on duty, who runs what", screen: "Crew", icon: "people-outline", roles: ["Owner", "Manager", "Engineer"], badge: () => (newWorkers ? { text: `${newWorkers} new`, tone: "info" } : null) },
    { title: "My machine", sub: "Start, stop, readings", screen: "MyMachines", icon: "locate-outline", roles: ["Operator", "Owner", "Manager", "Engineer"] },
    { title: "Weighbridge", sub: "Trucks in and out, yards, bags", screen: "Weighbridge", icon: "speedometer-outline", roles: ["Weighbridge", "Owner", "Manager"] },
    { title: "Bag count", sub: "Pellet bags into the store", screen: "BagCount", icon: "cube-outline", roles: ["Store", "Owner", "Manager"] },
    { title: "Maintenance jobs", sub: "Take a job, mark it fixed", screen: "Problems", icon: "construct-outline", roles: ["Fitter", "Owner", "Manager", "Engineer"], badge: () => (openJobs ? { text: `${openJobs} open`, tone: "warn" } : null) },
    { title: "Floor", sub: "All machines, what needs a look", screen: "Floor", icon: "grid-outline", roles: ["Owner", "Manager", "Engineer"], badge: () => (alerts ? { text: `${alerts} alert`, tone: "bad" } : null) },
    { title: "Report a problem", sub: "Goes straight to the fitters", screen: "ReportProblem", icon: "alert-circle-outline", roles: "all" },
  ];
  return tiles.filter((t) => t.roles === "all" || hasRole(roles, ...t.roles));
}

function TileList({ tiles }: { tiles: Tile[] }) {
  const nav = useNavigation<any>();
  return (
    <>
      {tiles.map((t) => {
        const b = t.badge?.();
        return (
          <Card key={t.screen} onPress={() => nav.navigate(t.screen)} style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 14, borderRadius: 18 }}>
            <IconTile name={t.icon} size={52} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 18, color: C.ink }}>{t.title}</Text>
              <Text style={{ color: C.sub, fontSize: 14 }}>{t.sub}</Text>
            </View>
            {b ? <Badge text={b.text} tone={b.tone} /> : null}
          </Card>
        );
      })}
    </>
  );
}

/** The first tab for everyone except operators (who get their machine): the screens their roles open. */
export default function Home() {
  const nav = useNavigation<any>();
  const { session, roles } = useAuth();
  const name = session!.person.full_name;
  const shown = useTiles();

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScreenHeader title="Factory" subtitle={`${name} · ${roles.map((r) => roleInfo(r).label).join(", ") || "No role yet"}`} initials={initialsOf(name)} onAvatar={() => nav.navigate("Me")} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 12 }}>
        {shown.length === 0 ? <Sub>Your role has no screens yet. Ask the engineer.</Sub> : null}
        <TileList tiles={shown} />
      </ScrollView>
    </View>
  );
}

/** Sign out, but try to send waiting entries first: a phone sends them under whoever is signed in. */
function useSafeSignOut() {
  const { signOut } = useAuth();
  return async () => {
    await syncNow();
    const left = (await pendingOps(1)).length;
    if (!left) return signOut();
    confirm(
      "Entries not sent yet",
      "There is no signal, so your entries are still on this phone. They can only be sent when you sign in again here. Sign out anyway?",
      "Sign out",
      signOut
    );
  };
}

/** The "Me" tab. */
export function Me() {
  const nav = useNavigation<any>();
  const { session, roles, activeRole, modes, setActiveRole } = useAuth();
  const sync = useSyncState();
  const counts = useOutboxCounts();
  const signOutSafely = useSafeSignOut();
  const name = session!.person.full_name;
  const D = useData();
  const me = session!.person.id;
  const mobile = D.person.find((p) => p.id === me)?.mobile as string | undefined;
  const toolsWithMe = toolsOut(D).filter((t) => t.to_person_id === me);
  const myPrs = D.purchase_request.filter((p) => p.requested_by === me).sort((a, b) => b.requested_at.localeCompare(a.requested_at)).slice(0, 5);

  // This shift: gate in and out, on duty, and who is in charge.
  const w = shiftWindow(D.shift);
  const att = w
    ? D.attendance.filter((a) => a.person_id === me && new Date(a.shift_start).getTime() === w.start.getTime()).sort((a, b) => String(b.gate_in).localeCompare(String(a.gate_in)))[0]
    : undefined;
  const onSite = onSiteMap(D).has(me);
  const inCharge = w ? D.shift_in_charge.find((s) => new Date(s.shift_start).getTime() === w.start.getTime()) : undefined;
  // Engineer and Supervisor have the same crew and floor screens: whichever of the two this person has.
  const crewMode = modes.find(isEngineerMode);
  const askEngineer = inCharge?.person_id === me && !!crewMode && !isEngineerMode(activeRole);
  // An operator who is also Security, Store, Fitter, Weighbridge or Engineer finds those screens here.
  const allTiles = useTiles();
  const otherScreens = roles.includes("Operator") && !roles.includes("Owner") && !roles.includes("Manager") ? allTiles.filter((t) => !["MyMachines", "ReportProblem"].includes(t.screen)) : [];
  const myMachines = roles.includes("Operator") ? D.machine.filter((m) => canRun(D, me, m, roles)).sort((a, b) => a.tag.localeCompare(b.tag)) : [];
  const Kv = ({ label, value }: { label: string; value: string }) => (
    <View style={{ flexBasis: "47%", flexGrow: 1, gap: 2 }}>
      <Sub>{label}</Sub>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 17, color: C.ink }}>{value}</Text>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScreenHeader title="Your details" subtitle={`${name} · ${w ? `${w.shift.name} shift` : "Off-shift"}`} initials={initialsOf(name)} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 14 }}>
        <Card style={{ alignItems: "center", gap: 8, paddingVertical: 24 }}>
          <Avatar text={initialsOf(name)} size={84} />
          <Text style={{ fontFamily: F.head, fontSize: 32, color: C.ink }}>{name}</Text>
          <Sub>{roles.map((r) => roleInfo(r).label).join(", ")}{mobile ? ` · ${mobile}` : ""}</Sub>
        </Card>
        {/* Someone the Owner gave attendance access to, working as a role whose tabs do not include it. */}
        {attendanceAccess(D, me, roles) !== "none" && !["Owner", "Manager", "Engineer", "Supervisor", "Accountant"].includes(activeRole) ? (
          <Btn kind="soft" title="Attendance sheet" onPress={() => nav.navigate("Attendance")} />
        ) : null}
        {modes.length > 1 ? (
          <Card>
            <Text style={{ fontFamily: F.head, fontSize: 24, color: C.ink }}>Working as</Text>
            <Chips options={modes.map((r) => ({ key: r, label: roleInfo(r).label }))} value={activeRole} onChange={(r) => r && setActiveRole(r)} />
            <Sub>{askEngineer ? `You are in charge this shift. Pick ${crewMode} for the crew and floor screens.` : "Your tabs change to the screens for the role you pick."}</Sub>
          </Card>
        ) : null}
        <Card>
          <Text style={{ fontFamily: F.head, fontSize: 24, color: C.ink }}>This shift</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 4 }}>
            <Kv label="Gate in (security)" value={att ? fmtTime(att.gate_in) : "-"} />
            <Kv label="Gate out" value={att?.gate_out ? fmtTime(att.gate_out) : onSite ? "On site" : "-"} />
            <Kv label="On duty (engineer)" value={att?.on_duty_at ? fmtTime(att.on_duty_at) : "-"} />
            <Kv label="In-charge" value={inCharge ? personName(D, inCharge.person_id) : "Not set"} />
          </View>
        </Card>
        {roles.includes("Operator") ? (
          <Card>
            <Text style={{ fontFamily: F.head, fontSize: 24, color: C.ink }}>Machines you can run</Text>
            <Row style={{ flexWrap: "wrap" }}>
              {myMachines.map((m) => (
                <View key={m.id} style={{ backgroundColor: C.greySoft, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4 }}>
                  <Text style={{ fontSize: 14, color: C.ink, fontWeight: "600" }}>{m.tag}</Text>
                </View>
              ))}
              {myMachines.length === 0 ? <Sub>None yet</Sub> : null}
            </Row>
            <Sub>The engineer sets this.</Sub>
          </Card>
        ) : null}
        {otherScreens.length ? (
          <>
            <SectionTitle>Your other screens</SectionTitle>
            <TileList tiles={otherScreens} />
          </>
        ) : null}
        {toolsWithMe.length ? (
          <Card>
            <Text style={{ fontFamily: F.head, fontSize: 24, color: C.ink }}>Tools with you</Text>
            {toolsWithMe.map((t) => <Row key={t.id}><T style={{ flex: 1 }}>{itemName(D, t.item_id)}{num(t.qty) > 1 ? ` x ${num(t.qty)}` : ""}</T><Sub>back by {fmtTime(t.due_back)}</Sub></Row>)}
          </Card>
        ) : null}
        <Card>
          <Row>
            <Text style={{ fontFamily: F.head, fontSize: 24, color: C.ink, flex: 1 }}>Requests</Text>
            <Btn small kind="ghost" title="Request something" onPress={() => nav.navigate("NewPR", {})} />
          </Row>
          <Sub>Ask for anything the factory needs: tools, spares, safety gear.</Sub>
          {myPrs.map((p) => <Row key={p.id}><T style={{ flex: 1 }}>{p.pr_no} · {prText(D, p)}</T><Badge text={p.status} tone={PR_TONE[p.status]} /></Row>)}
        </Card>
        <Btn title={sync.syncing ? "Syncing..." : "Sync now"} kind="soft" onPress={() => syncNow().then(() => undefined)} busy={sync.syncing} />
        <Card onPress={() => nav.navigate("SyncStatus")} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Icon name="alert-circle-outline" />
          <View style={{ flex: 1 }}>
            <T bold>Entries refused by the server</T>
            <Sub>{counts.rejected ? `${counts.rejected} to look at` : "Nothing refused"}</Sub>
          </View>
          <Icon name="chevron-forward" color={C.grey} />
        </Card>
        {sync.needsSignIn ? <Text style={{ color: C.red, fontWeight: "700" }}>Sign out and sign in again with signal to send your entries.</Text> : null}
        <Btn title="Sign out" kind="danger" onPress={signOutSafely} />
      </ScrollView>
    </View>
  );
}

export function SyncStatus() {
  const sync = useSyncState();
  const counts = useOutboxCounts();
  const [rejected, setRejected] = useState<Rejected[]>([]);
  useEffect(() => { rejectedList().then(setRejected); }, [counts.rejected]);

  return (
    <Screen>
      <Card>
        <T bold>{sync.online ? "Phone has a connection" : "No connection"}</T>
        <Sub>Server: {getServerUrl() || "not set"}</Sub>
        <Sub>Last updated: {sync.lastOk ? fmtDateTime(sync.lastOk) : "never"}</Sub>
        <Sub>{counts.pending} entries waiting to be sent</Sub>
        {sync.error ? <Text style={{ color: C.red }}>{sync.error}</Text> : null}
      </Card>
      <Btn title="Sync now" onPress={() => syncNow().then(() => undefined)} busy={sync.syncing} />

      <SectionTitle>Refused by the server</SectionTitle>
      {rejected.length === 0 ? <Sub>Nothing refused.</Sub> : null}
      {rejected.map((r) => (
        <Card key={r.id}>
          <T bold>{r.table.replace(/_/g, " ")}</T>
          <Text style={{ color: C.red }}>{r.error}</Text>
          <Sub>{fmtDateTime(r.at)}. Tell the engineer so it can be corrected.</Sub>
        </Card>
      ))}
      {rejected.length ? <Btn title="Clear this list" kind="ghost" onPress={() => clearRejected().then(() => say("Cleared"))} /> : null}
    </Screen>
  );
}