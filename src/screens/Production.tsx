// What was made: pellet bags counted and the briquette 1-minute weight. Operators, Supervisors and Engineers enter
// these from their own tabs (and the Owner and Managers too), not only from the weighbridge or a running machine.
import React, { useState } from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Screen, H, Sub, Card, T, Btn, Field, Chips, say, useAction, Empty } from "../ui";
import { useAuth } from "../auth";
import { newId, save, useData } from "../store";
import { bagCounts, briquetteKg, briquetteWeighing, mayRecordProduction, num, runAt } from "../rules";
import { clockToDate, fmtTime, nptClock, shiftWindow } from "../time";

/** The card with the two buttons. Shows only to those who may record what was made. */
export function ProductionCard() {
  const nav = useNavigation<any>();
  const { roles } = useAuth();
  const D = useData();
  if (!mayRecordProduction(roles)) return null;
  const pellet = D.material.find((m) => m.kind !== "Raw" && m.bag_kg != null);
  const hasBriq = D.machine.some((m) => m.stage === "briquette");
  if (!pellet && !hasBriq) return null;
  const now = new Date();
  const from = shiftWindow(D.shift)?.start ?? new Date(now.getTime() - 12 * 3_600_000);
  const bags = bagCounts(D, from, now).reduce((n, b) => n + num(b.bags), 0);
  const briqT = briquetteKg(D, from, now) / 1000;
  return (
    <Card style={{ gap: 10 }}>
      <T bold style={{ fontSize: 17 }}>Production</T>
      <Sub>{`This shift: ${bags.toLocaleString("en-US")} pellet bags · ${briqT.toFixed(2)} t briquettes`}</Sub>
      <View style={{ gap: 8 }}>
        {pellet ? <Btn title="Pellets made: record bags" kind="soft" onPress={() => nav.navigate("BagCount")} /> : null}
        {hasBriq ? <Btn title="Briquettes made: 1-minute weight" kind="soft" onPress={() => nav.navigate("BriquetteWeight")} /> : null}
      </View>
    </Card>
  );
}

/** Enter one minute of briquette output. Briquettes are counted at this weight for the running time until the next weighing. */
export function BriquetteWeight() {
  const nav = useNavigation<any>();
  const { session } = useAuth();
  const D = useData();
  const me = session!.person.id;
  const machines = D.machine.filter((m) => m.stage === "briquette").sort((a, b) => String(a.tag).localeCompare(String(b.tag)));
  const [machineId, setMachineId] = useState<string | null>(machines.length === 1 ? machines[0].id : null);
  const [kg, setKg] = useState("");
  const [at, setAt] = useState(nptClock());
  const { busy, run } = useAction();
  if (machines.length === 0) return <Screen><Empty text="No briquette machine is set up." /></Screen>;

  const when = clockToDate(at);
  const running = machineId && when ? runAt(D, machineId, when.getTime()) : null;
  const last = machineId ? D.log_reading.filter((r) => r.machine_id === machineId && num(r.one_min_kg) > 0).sort((a, b) => String(a.at).localeCompare(String(b.at))).pop() : undefined;

  const submit = () =>
    run(async () => {
      if (!machineId) throw new Error("Choose the briquette machine");
      const row = briquetteWeighing(D, newId(), machineId, kg, clockToDate(at), me);
      await save({ table: "log_reading", row });
      say("Saved", `${num(row.one_min_kg)} kg a minute = ${(num(row.one_min_kg) * 0.06).toFixed(2)} t per hour, from ${fmtTime(row.at)}.`);
      nav.goBack();
    });

  return (
    <Screen>
      <H>Briquettes made</H>
      <Sub>Weigh one minute of output. Briquettes are counted at this weight for the running time until the next weighing.</Sub>
      {machines.length > 1 ? <Chips value={machineId} onChange={setMachineId} options={machines.map((m) => ({ key: m.id, label: `${m.tag} · ${m.name}` }))} /> : <T bold>{`${machines[0].tag} · ${machines[0].name}`}</T>}
      {last ? <Sub>{`Last weighing ${num(last.one_min_kg)} kg at ${fmtTime(last.at)}`}</Sub> : null}
      <Field label="1-minute weight (kg)" value={kg} onChangeText={(v) => setKg(v.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" />
      {Number(kg) > 0 ? <T bold>{`= ${(Number(kg) * 0.06).toFixed(2)} t per hour`}</T> : null}
      <Field label="Time" value={at} onChangeText={(v) => setAt(v.replace(/[^\d:.]/g, ""))} keyboardType="numbers-and-punctuation" hint="24-hour time, Nepal, like 14:30" />
      {machineId && when && !running ? <Sub>The machine was not running at this time. The weight counts from when it next runs.</Sub> : null}
      <Btn title="Save weight" onPress={submit} busy={busy} />
    </Screen>
  );
}
