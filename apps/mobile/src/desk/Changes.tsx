import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { PhoneTurn } from '@desk2/protocol';
import { folderName } from './logic';
import { C, Icon, ICON, MEDIUM, T, themed } from './ui';

/** One changed file; its lines open under it. */
export function FileChange({ file: f, start }: { file: PhoneTurn['files'][number]; start: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <View style={s.file}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${f.path}, +${f.added} −${f.removed}`} onPress={() => setOpen(!open)} style={s.top}>
        <Icon d={ICON.file} size={16} color={C.subtle} />
        <T mono one style={{ flex: 1, fontSize: 13.5, ...MEDIUM }}>{folderName(f.path)}</T>
        <T mono look="sm" color={C.done}>{`+${f.added}`}</T>
        <T mono look="sm" color={C.minus}>{`−${f.removed}`}</T>
        <Icon d={open ? ICON.down : ICON.right} size={16} color={C.subtle} />
      </Pressable>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: C.line, paddingVertical: 6 }}>
          <T mono look="xs" color={C.subtle} style={{ paddingHorizontal: 12, paddingBottom: 4 }}>{f.path}</T>
          <ScrollView horizontal>
            <View>
              {f.lines.map((l, i) => (
                <T
                  key={i} selectable mono color={l.startsWith('+') || l.startsWith('-') ? C.text : C.muted}
                  style={{ fontSize: 12.5, lineHeight: 20, paddingHorizontal: 12, backgroundColor: l.startsWith('+') ? C.doneTint : l.startsWith('-') ? C.minusTint : undefined }}
                >{l || ' '}</T>
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  file: { marginHorizontal: 16, marginBottom: 10, borderWidth: 1, borderColor: C.line, borderRadius: 12, overflow: 'hidden', backgroundColor: C.card },
  top: { height: 46, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12 },
}));
