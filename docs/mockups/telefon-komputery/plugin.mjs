// Puts parts.tsx into the real screens while the mockup is built. When the code of the app has changed in one of these
// places, the build stops instead of showing a mockup without its new part.
import fs from "node:fs";
import path from "node:path";
const here = import.meta.dirname, PARTS = JSON.stringify(path.join(here, "parts.tsx"));
const use = (names) => `import { ${names} } from ${PARTS};\n`;
/** [from, to, how many times] */
const EDITS = {
  "App.tsx": [use("useFleet, useFleetTransport, useWish, Switcher, NoneOn, FleetSheets"), [
    ["= useDeskTransport(locale);", "= useFleetTransport(useDeskTransport(locale), locale);"],
    ["  const name = computer?.name ?? last?.name ?? 'Desk';", "  const fleet = useFleet();\n  useWish(open, openSession);\n  const name = fleet.nameNow() ?? computer?.name ?? last?.name ?? 'Desk';"],
    ["  const banner = online === false ? <Offline w={w}", "  const banner = <>{top ? null : <Switcher />}{fleet.noneOn() ? <NoneOn /> : online === false ? <View style={{ marginHorizontal: fleet.many() ? 4 : 0 }}><Offline w={w}"],
    ["waking={waking > 0} canWake={canWake} onWake={wake} /> : null;\n  const flat", "waking={waking > 0} canWake={canWake} onWake={wake} /></View> : null}</>;\n  const flat"],
    ["where: current ? placeOf(current) : undefined", "where: fleet.where(current ? placeOf(current) : '')", 2],
    ["const where = [project, current?.branch]", "const where = [fleet.prefix(), project, current?.branch]"],
    ["waits={on ? waiting : NONE} busy", "waits={fleet.merge(on ? waiting : NONE)} busy"],
    ["w.nowRuns(working, asking)", "w.nowRuns(working + fleet.worksElsewhere(), asking + fleet.elsewhere().length)"],
    ["waits: waiting, onWait:", "waits: fleet.merge(waiting), onWait:"],
    ["waiting={on ? waiting.length : 0}", "waiting={(on ? waiting.length : 0) + fleet.elsewhere().length}"],
    ["  const onWait = (wait: Wait) => {", "  const onWait = (wait: Wait) => {\n    if (fleet.foreign(wait)) { fleet.go((wait as any).pc, { k: 'session', slug: wait.slug! }); return; }"],
    ["  const onWaitAnswer = (wait: Wait, allow: boolean) => {", "  const onWaitAnswer = (wait: Wait, allow: boolean) => {\n    if (fleet.foreign(wait)) { fleet.answer(wait, allow); notify(allow ? w.allowed : w.rejected); return; }"],
    ["{link ? null : sheets()}", "{link ? null : sheets()}\n      {link ? null : <FleetSheets w={w} onAdd={() => open({ k: 'pair' })} />}"],
    ["text={w.connectText}", "text={node ? fleet.addText(w.connectText) : w.connectText}"],
    ["onDisconnect={() => confirm(", "onDisconnect={() => fleet.many() ? fleet.show(`remove:${fleet.at()}`) : confirm("],
    ["w={w} call={live} computer={name}", "w={w} call={live} computer={fleet.ring ? fleet.get('pc').name : name}"],
  ]],
  "src/desk/MoreScreens.tsx": [use("Switcher"), [["        <Top title={w.tabMore}>", "        <Switcher />\n        <Top title={w.tabMore}>"]]],
  "src/desk/Home.tsx": [use("From"), [["      <T accessibilityRole=\"header\" numberOfLines={2} style={STRONG}>{wait.title}</T>", "      <From wait={wait} />\n      <T accessibilityRole=\"header\" numberOfLines={2} style={STRONG}>{wait.title}</T>"]]],
  "src/desk/Sessions.tsx": [use("Switcher, From, useFleet"), [
    ["  const { w, online } = p;\n  if (!p.places.length)", "  const { w, online } = p;\n  const fleet = useFleet();\n  if (!p.places.length)"],
    ["      <Pressable accessibilityRole=\"button\" onPress={p.onComputer}", "      {fleet.many() ? null : <Pressable accessibilityRole=\"button\" onPress={p.onComputer}"],
    ["      </Pressable>\n      <View style={{ paddingLeft: 12, paddingRight: 6 }}>", "      </Pressable>}\n      <View style={{ paddingLeft: 12, paddingRight: 6 }}>"],
    ["              <T numberOfLines={2} style={MEDIUM}>{wait.title}</T>", "              <From wait={wait} />\n              <T numberOfLines={2} style={MEDIUM}>{wait.title}</T>"],
    ["        <Scroll>\n          <Top title={w.tabSessions}", "        <Scroll>\n          <Switcher />\n          <Top title={w.tabSessions}"],
  ]],
  "src/desk/ChatScreen.tsx": [use("Strip, ChatPlace"), [
    ["onMenu={onMenu} onTabs={onTabs} />\n      <Keyboard>", "onMenu={onMenu} onTabs={onTabs} />\n      <Strip />\n      <Keyboard>"],
    ["        <Txt strong one style={{ flexShrink: 1 }}>{title}</Txt>", "        <View style={{ flexShrink: 1, minWidth: 0 }}><Txt strong one style={{ flexShrink: 1 }}>{title}</Txt><ChatPlace /></View>"],
  ]],
  "src/desk/SessionScreens.tsx": [use("Strip"), [["state={state} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />", "state={state} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />\n      <Strip />"]]],
  "src/desk/AskCard.tsx": ["", [
    ["function Questions({ w, who, questions, busy, onAnswer }: { w: Words; who: string;", "function Questions({ w, who, where, questions, busy, onAnswer }: { where?: string; w: Words; who: string;"],
    ["<Questions w={w} who={who}", "<Questions w={w} who={who} where={ask.where}"],
    ["title={questions.length === 1 ? questions[0].question : w.asksYou(who)}", "title={questions.length === 1 ? questions[0].question : w.asksYou(who)} note={where}"],
  ]],
  "src/desk/words.ts": ["", [["changeComputer: 'Połącz inny komputer'", "changeComputer: 'Dodaj komputer'"], ["changeComputer: 'Connect another computer'", "changeComputer: 'Add a computer'"]]],
};
export const insert = { name: "insert", setup(b) {
  b.onLoad({ filter: /apps\/mobile\/.*\.tsx?$/ }, ({ path: file }) => {
    const hit = Object.keys(EDITS).find((f) => file.endsWith(`/apps/mobile/${f}`));
    if (!hit) return;
    const [head, swaps] = EDITS[hit];
    let code = fs.readFileSync(file, "utf8");
    for (const [from, to, times = 1] of swaps) {
      const n = code.split(from).length - 1;
      if (n !== times) return { errors: [{ text: `${hit}: miejsce „${from.slice(0, 70)}” jest ${n} razy, a miało być ${times}` }] };
      code = code.replaceAll(from, () => to);
    }
    return { contents: head + code, loader: file.endsWith("x") ? "tsx" : "ts" };
  });
} };
