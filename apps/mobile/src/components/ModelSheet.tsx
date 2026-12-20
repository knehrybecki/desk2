import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { ModelOption, PermModeId, PermOption } from '../types';
import { Avatar } from './Avatar';
import { BottomSheet } from './BottomSheet';
import { CheckIcon } from './Icons';

interface ModelSheetProps {
  visible: boolean;
  models: ModelOption[];
  modelIdx: number;
  effortIdx: number;
  permId: PermModeId;
  permOptions: PermOption[];
  onPickModel: (idx: number) => void;
  onPickEffort: (idx: number) => void;
  onPickPerm: (id: PermModeId) => void;
  onClose: () => void;
}

export function ModelSheet({
  visible,
  models,
  modelIdx,
  effortIdx,
  permId,
  permOptions,
  onPickModel,
  onPickEffort,
  onPickPerm,
  onClose,
}: ModelSheetProps) {
  const { theme } = useTheme();
  const { t } = useI18n();
  const effortLabels = [t.effortLow, t.effortMid, t.effortHigh, t.effortMax];

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t.modelSheetTitle}>
      <View style={styles.group}>
        <Text style={[styles.lbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
          {t.modelLbl}
        </Text>
        <View style={styles.list}>
          {models.map((m, idx) => {
            const on = idx === modelIdx;
            return (
              <Pressable
                key={m.id}
                onPress={() => onPickModel(idx)}
                style={({ pressed }) => [
                  styles.opt,
                  {
                    backgroundColor: on || pressed ? theme.elevated2 : theme.canvas,
                    borderColor: on ? theme.fgMuted : theme.hairline,
                  },
                ]}
              >
                <View style={styles.optMain}>
                  <Avatar id={m.av} size="xs" />
                  <View style={styles.col}>
                    <Text style={[styles.optName, { color: theme.fg, fontFamily: FONTS.sans }]}>
                      {m.name}
                    </Text>
                    <Text style={[styles.optSub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                      {m.vendor}
                    </Text>
                  </View>
                </View>
                {on ? <CheckIcon size={16} color={theme.emerald} strokeWidth={2.2} /> : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.group}>
        <Text style={[styles.lbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
          {t.effortLbl}
        </Text>
        <View
          style={[
            styles.seg,
            { backgroundColor: theme.canvas, borderColor: theme.hairline },
          ]}
        >
          {effortLabels.map((label, idx) => {
            const on = idx === effortIdx;
            return (
              <Pressable
                key={label}
                onPress={() => onPickEffort(idx)}
                style={[
                  styles.segBtn,
                  on && { backgroundColor: theme.ctaBg },
                ]}
              >
                <Text
                  style={[
                    styles.segTxt,
                    {
                      color: on ? theme.ctaFg : theme.fgMuted,
                      fontWeight: on ? '600' : '500',
                      fontFamily: FONTS.sans,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.group}>
        <Text style={[styles.lbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
          {t.permLbl}
        </Text>
        <View style={styles.list}>
          {permOptions.map((pm) => {
            const on = pm.id === permId;
            return (
              <Pressable
                key={pm.id}
                onPress={() => onPickPerm(pm.id)}
                style={({ pressed }) => [
                  styles.opt,
                  {
                    backgroundColor: on || pressed ? theme.elevated2 : theme.canvas,
                    borderColor: on ? theme.fgMuted : theme.hairline,
                  },
                ]}
              >
                <View style={styles.col}>
                  <Text style={[styles.optName, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {t[pm.nameKey]}
                  </Text>
                  <Text style={[styles.optSub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                    {t[pm.descKey]}
                  </Text>
                </View>
                {on ? <CheckIcon size={16} color={theme.emerald} strokeWidth={2.2} /> : null}
              </Pressable>
            );
          })}
        </View>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: 6,
  },
  lbl: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 2,
  },
  list: {
    gap: 6,
  },
  opt: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: RADII.xl,
    borderWidth: 1,
  },
  optMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  col: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  optName: {
    fontSize: 14,
    fontWeight: '600',
  },
  optSub: {
    fontSize: 12,
  },
  seg: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: RADII.key,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segTxt: {
    fontSize: 13,
  },
});
