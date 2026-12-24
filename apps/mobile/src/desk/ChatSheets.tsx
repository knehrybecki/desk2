import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { PhoneQueueMode, PhoneTurn } from '@desk2/protocol';
import { clock, stepRows, stepsOf, type Step } from './chatLogic';
import { LowSheet, Meter, Minus, NUMBERS, Plus, Pos, Stack, TOUCH, Txt } from './chatKit';
import { languageOf } from './highlight';
import { changes, folderName, lasted } from './logic';
import { Coloured } from './Markdown';
import { permissionIcon } from './permissionIcon';
import type { Pick } from './pickFile';
import { AgentIcon, C, Icon, ICON, themed } from './ui';
import type { Words } from './words';

export interface Options {
  /** Missing where a conversation takes no files, has no model to choose or no permissions. */
  onAttach?: (kind: Pick) => void; model?: { agent: string; name: string; effort: string; onPress: () => void }; permission?: { value: string; onPress: () => void };
  /** Of a bot: when it works by itself. */
  schedule?: string; computer: string; where: string;
  /** How full the memory of the conversation is, in percent. */
  context?: number | null; onCall: () => void;
}

/** Everything that is not needed for each message: what to add, and how this conversation works. */
export function OptionsSheet({ w, onAttach, model, permission, schedule, computer, where, context, onCall, onClose }: Options & { w: Words; onClose: () => void }) {
  const { fontScale } = useWindowDimensions();
  const c = w.conv;
  const tile = (d: string, label: string, run: () => void) => (
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={run} style={({ pressed }) => [s.tile, { flexBasis: 68 * fontScale }, pressed && { backgroundColor: C.p3 }]}>
      <Icon d={d} size={24} color={C.muted} />
      <Txt size="sm" one style={{ fontWeight: '500' }}>{label}</Txt>
    </Pressable>
  );
  return (
    <LowSheet title={c.options} closeLabel={w.close} resizeLabel={c.resize} onClose={onClose}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {onAttach ? [tile(ICON.picture, c.photo, () => onAttach('photo')), tile(ICON.camera, c.camera, () => onAttach('camera')), tile(ICON.file, c.file, () => onAttach('document'))] : null}
        {tile(ICON.wave, c.voice, onCall)}
      </View>
      <Stack>
        {model ? <Pos left={model.agent ? <AgentIcon agent={model.agent} size={24} /> : <Icon d={ICON.spark} size={24} color={C.muted} />} title={model.name || w.modelUnknown} note={model.effort ? c.thinking(model.effort) : ''} onPress={model.onPress} /> : null}
        {permission ? <Pos left={<Icon d={permissionIcon(permission.value)} size={24} color={permission.value === 'yolo' ? C.waiting : C.muted} />} title={w.permissionLong[permission.value] ?? permission.value} note={(w.permissionNotes as Record<string, string>)[permission.value] ?? ''} onPress={permission.onPress} /> : null}
        {schedule ? <Pos d={ICON.clock} title={schedule} note={c.botAlone} /> : null}
        <Pos d={ICON.laptop} title={computer} note={where} />
        {typeof context === 'number' ? <Pos d={ICON.layers} title={c.context(Math.round(context))} right={<Meter percent={context} full={context > 90} />} /> : null}
      </Stack>
      <Txt size="xs" muted style={{ paddingHorizontal: 8 }}>{c.tip}</Txt>
    </LowSheet>
  );
}

const MOMENTS: [PhoneQueueMode, string][] = [['during', ICON.bolt], ['after', ICON.clock], ['now', ICON.chat], ['later', ICON.bookmark]];

/** When the agent, which works now, gets the message that is being written. */
export function WhenSheet({ w, value, onPick, onClose }: { w: Words; value: PhoneQueueMode; onPick: (mode: PhoneQueueMode) => void; onClose: () => void }) {
  return (
    <LowSheet title={w.queueTitle} closeLabel={w.close} resizeLabel={w.conv.resize} onClose={onClose}>
      <Stack>
        {MOMENTS.map(([mode, d]) => <Pos key={mode} role="radio" d={d} title={w.queue[mode]} note={w.queueNotes[mode]} on={mode === value} right={mode === value ? <Icon d={ICON.check} size={24} /> : null} onPress={() => onPick(mode)} />)}
      </Stack>
    </LowSheet>
  );
}

function Command({ w, step }: { w: Words; step: Step }) {
  const [open, setOpen] = useState(false);
  const time = step.ms === undefined ? '' : lasted(step.ms, w);
  const failed = step.state === 'failed';
  const said = failed ? w.conv.failed : step.state ? w.commandStates[step.state] : '';
  return (
    <Pos
      d={ICON.terminal} title={step.name} label={[step.name, step.detail, said, time].filter(Boolean).join(', ')} onPress={() => setOpen(!open)}
      note={<Txt mono size="sm" muted numberOfLines={open ? undefined : 2}>{[step.detail, !open && time].filter(Boolean).join(', ')}</Txt>}
      right={failed ? <Txt size="sm" color={C.minusText}>{w.conv.failed}</Txt> : step.state === 'done' ? <Icon d={ICON.check} color={C.muted} /> : said ? <Txt size="sm" muted>{said}</Txt> : null}
    />
  );
}

function Several({ title, details, edit }: { title: string; details: string[]; edit: boolean }) {
  const [open, setOpen] = useState(false);
  const names = details.map(folderName).join(', ');
  // One step says everything in its title.
  const more = details.length > 1 || (details.length === 1 && !title.includes(folderName(details[0])));
  return (
    <Pos
      d={edit ? ICON.pencil : ICON.search} title={title} label={[title, more && names].filter(Boolean).join(', ')} onPress={details.length ? () => setOpen(!open) : undefined} right={null}
      note={open ? <Txt selectable mono size="sm" muted>{details.join('\n')}</Txt> : more ? <Txt size="sm" muted numberOfLines={2}>{names}</Txt> : undefined}
    />
  );
}

/** What the agent did in one answer, and with which model. */
export function StepsSheet({ w, turn, model, effort, onFiles, onClose }: { w: Words; turn: PhoneTurn; model: string; effort: string; onFiles: () => void; onClose: () => void }) {
  const rows = stepRows(stepsOf(turn), w);
  const paths = [...new Set(turn.files.map((f) => f.path))];
  const note = [model, model && effort ? w.conv.level(effort) : '', turn.started ? w.conv.since(clock(turn.started)) : ''].filter(Boolean).join(', ');
  return (
    <LowSheet title={w.conv.steps} note={note} closeLabel={w.close} resizeLabel={w.conv.resize} onClose={onClose}>
      <Stack>
        {rows.map((row, i) => ('command' in row ? <Command key={i} w={w} step={row.command} /> : <Several key={i} {...row} />))}
        {paths.map((path) => {
          const one = changes(turn.files.filter((f) => f.path === path))!;
          return <Pos key={path} d={ICON.file} title={folderName(path)} label={`${folderName(path)}, +${one.added} −${one.removed}`} note={<View style={s.sums}><Plus n={one.added} /><Minus n={one.removed} /></View>} onPress={onFiles} />;
        })}
      </Stack>
    </LowSheet>
  );
}

function Diff({ file: f, start }: { file: PhoneTurn['files'][number]; start: boolean }) {
  const [open, setOpen] = useState(start);
  const lang = languageOf(f.path);
  return (
    <View style={s.diff}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${f.path}, +${f.added} −${f.removed}`} onPress={() => setOpen(!open)} style={s.diffTop}>
        <Txt strong one style={{ flex: 1 }}>{folderName(f.path)}</Txt>
        <Plus n={f.added} /><Minus n={f.removed} />
        <Icon d={open ? ICON.down : ICON.right} color={C.muted} />
      </Pressable>
      {open ? (
        <>
          <Txt selectable size="xs" muted style={{ paddingHorizontal: 16, paddingBottom: 8 }}>{f.path}</Txt>
          <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1 }}>
            <View style={{ flexGrow: 1, paddingBottom: 12 }}>
              {f.lines.map((l, i) => {
                const [plus, minus] = [l.startsWith('+'), l.startsWith('-')];
                return (
                  <Txt key={i} selectable mono size="sm" style={{ lineHeight: 24, paddingHorizontal: 16, backgroundColor: plus ? C.doneTint : minus ? C.minusTint : undefined }}>
                    {plus || minus || l.startsWith(' ') ? <>{`${l[0]} `}<Coloured code={l.slice(1)} lang={lang} /></> : l || ' '}
                  </Txt>
                );
              })}
            </View>
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

/** What changed in the files, over the conversation. The first file is open. */
export function ChangesSheet({ w, files, onClose }: { w: Words; files: PhoneTurn['files']; onClose: () => void }) {
  const sum = changes(files);
  if (!sum) return null;
  return (
    <LowSheet
      tall title={w.conv.changesIn(sum.count)} closeLabel={w.close} resizeLabel={w.conv.resize} onClose={onClose}
      note={<View style={s.sums}><Txt size="sm" muted style={NUMBERS}>{w.conv.total}</Txt><Plus n={sum.added} /><Minus n={sum.removed} /></View>}
    >
      {files.map((f, i) => <Diff key={`${f.path}${i}`} file={f} start={i === 0} />)}
    </LowSheet>
  );
}

const s = themed(() => StyleSheet.create({
  tile: { flexGrow: 1, minHeight: 72, paddingVertical: 12, paddingHorizontal: 4, borderRadius: 16, backgroundColor: C.p2, alignItems: 'center', justifyContent: 'center', gap: 4 },
  sums: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  diff: { borderRadius: 16, backgroundColor: C.p2, overflow: 'hidden' },
  diffTop: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: 16 },
}));
