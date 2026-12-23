import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { Badge, Btn, C, Card, Empty, F, Row, SectionTitle, Sheet, Spacer, Sub, T, Text } from "../ui";
import { useAuth } from "../auth";
import { requestDays } from "../sync";
import { useData } from "../store";
import { personName } from "../rules";
import { lastMeter, openSession, vehStats, meterOf } from "../vehicles";
import { DAY, fmtTime, productionDayStart } from "../time";
import { TabScreen } from "../tabs";
import { FuelPanel, StopPanel } from "./DriverVehicle";

const ms = (v: any) => new Date(v).getTime();
const h1 = (n: number) => n.toFixed(1);

/**
 * Vehicles & fuel for the accountant: every vehicle, whether it is working, its hours and diesel over the last 7 days,
 * and diesel fills entered for any vehicle. Work is still started by the driver on their own phone.
 */
export default function Fleet() {
  const { session } = useAuth();
  const D = useData();
  const me = session!.person.id;
  const [sel, setSel] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "fuel" | "stop">(null);

  // A phone normally keeps 3 days of records; the 7-day figures need more.
  useEffect(() => { requestDays(30); }, []);
  const now = Date.now();
  const vehicles = [...D.vehicle].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const vname = (id: string) => D.vehicle.find((x) => x.id === id)?.name ?? "?";
  const t0 = productionDayStart().getTime();
  const fillsToday = D.diesel_fill.filter((f) => ms(f.at) >= t0).sort((a, b) => ms(b.at) - ms(a.at));
  const litresToday = fillsToday.reduce((n, f) => n + Number(f.litres), 0);

  const v = vehicles.find((x) => x.id === sel);
  const os = v ? openSession(D, v.id) : null;
  const close = () => { setPanel(null); setSel(null); };

  return (
    <>
      <TabScreen title="Vehicles & fuel">
        <Row style={{ gap: 12 }}>
          <Card style={{ flex: 1, gap: 2, padding: 12, borderRadius: 14 }}>
            <Text style={{ fontFamily: F.head, fontSize: 34, color: C.ink, lineHeight: 38 }}>{vehicles.filter((x) => openSession(D, x.id)).length}</Text>
            <Sub>Working now</Sub>
          </Card>
          <Card style={{ flex: 1, gap: 2, padding: 12, borderRadius: 14 }}>
            <Text style={{ fontFamily: F.head, fontSize: 34, color: C.ink, lineHeight: 38 }}>{litresToday.toLocaleString("en-US")} L</Text>
            <Sub>Diesel today</Sub>
          </Card>
        </Row>

        {vehicles.length === 0 ? <Empty text="No vehicles yet. They are added on the laptop (Setup lists)." /> : null}
        {vehicles.map((x) => {
          const open = openSession(D, x.id);
          const st = vehStats(D, x.id, now - 7 * DAY, now + 1);
          const meter = lastMeter(D, x.id);
          return (
            <Card key={x.id} style={{ gap: 6, padding: 14, borderRadius: 16 }}>
              <Row>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 17, color: C.ink }}>{x.name}</Text>
                  <Sub>{x.type}{x.reg_no ? ` · ${x.reg_no}` : ""}</Sub>
                </View>
                {open ? <Badge text="Working" tone="good" /> : <Badge text="Parked" />}
              </Row>
              {open ? <Sub>{open.job ? `${open.job} · ` : ""}since {fmtTime(open.started_at)} · {personName(D, open.driver_id)}</Sub> : null}
              <Row style={{ gap: 12 }}>
                <Kv label={meterOf(x).name} value={meter != null ? meterOf(x).amount(meter) : "-"} />
                <Kv label="7 days" value={`${meterOf(x).amount(st.hrs)} · ${Math.round(st.lit)} L`} />
                <Kv label="Diesel use" value={meterOf(x).use(st.lph) ?? "-"} />
              </Row>
              <Row style={{ gap: 10 }}>
                <View style={{ flex: 1 }}><Btn small title="Add diesel" onPress={() => { setSel(x.id); setPanel("fuel"); }} /></View>
                {open ? <View style={{ flex: 1 }}><Btn small kind="ghost" title="Stop work" onPress={() => { setSel(x.id); setPanel("stop"); }} /></View> : null}
              </Row>
            </Card>
          );
        })}

        <SectionTitle>{`Diesel today · ${fillsToday.length}`}</SectionTitle>
        <Card>
          {fillsToday.length === 0 ? <Sub>No diesel filled yet today.</Sub> : fillsToday.map((f) => (
            <Row key={f.id} style={{ gap: 8 }}>
              <T bold>{fmtTime(f.at)}</T>
              <Text style={{ flex: 1, color: C.ink, fontSize: 14 }}>{vname(f.vehicle_id)} · {personName(D, f.by)}</Text>
              <Spacer />
              <Sub>{Number(f.litres)} L</Sub>
            </Row>
          ))}
        </Card>
      </TabScreen>

      <Sheet visible={panel === "fuel" && !!v} title={`Add diesel · ${v?.name ?? ""}`} onClose={close}>
        {v ? <FuelPanel key={v.id} v={v} me={me} last={lastMeter(D, v.id)} onDone={close} /> : null}
      </Sheet>
      <Sheet visible={panel === "stop" && !!os} title={`Stop work · ${v?.name ?? ""}`} onClose={close}>
        {os ? <StopPanel key={os.id} os={os} onDone={close} /> : null}
      </Sheet>
    </>
  );
}

function Kv({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Sub>{label}</Sub>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: C.ink }}>{value}</Text>
    </View>
  );
}
