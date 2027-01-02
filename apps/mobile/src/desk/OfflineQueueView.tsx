import { Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Act, NUMBERS, Txt } from './chatKit';
import { lasted } from './logic';
import { isEditableOfflineStatus } from './offlineQueue';
import type { OfflineMessage } from './offlineQueueStore';
import { C, Icon, ICON, MEDIUM, Spinner, STRONG, themed } from './ui';
import type { Words } from './words';

function formatAge(createdAt: number, now: number, w: Words): string {
  const diff = Math.max(0, now - createdAt);
  if (diff < 60_000) return w.now;
  return lasted(diff, w);
}

/** Compact offline connection strip shown above the active Composer (never hides Composer). */
export function OfflineConnStrip({
  w,
  name,
  note,
  canWake,
  waking,
  onWake,
  showPlatformNote,
}: {
  w: Words;
  name: string;
  note: string;
  canWake: boolean;
  waking: boolean;
  onWake: () => void;
  showPlatformNote: boolean;
}) {
  const q = w.offlineQueue;
  return (
    <View style={s.stripWrap}>
      <View style={s.strip}>
        <Icon d={ICON.clock} size={18} color={C.waiting} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size="sm" strong one>{w.silent(name)}</Txt>
          <Txt size="xs" muted numberOfLines={2}>{note}</Txt>
        </View>
        {canWake ? <Act label={waking ? w.wakingShort : w.wake} disabled={waking} onPress={onWake} /> : null}
      </View>
      {showPlatformNote ? (
        <View style={s.platformNote}>
          <Txt size="xs" muted>
            {Platform.OS === 'ios' ? q.iosBackgroundNote : q.androidBackgroundNote}
          </Txt>
        </View>
      ) : null}
    </View>
  );
}

/** Clear amber safety notice for actions that NEVER enter the offline queue. */
export function OfflineSafetyNotice({ text }: { text: string }) {
  return (
    <View accessibilityRole="alert" style={s.safety}>
      <Icon d={ICON.clock} size={16} color={C.waiting} />
      <Txt size="xs" style={{ flex: 1 }}>{text}</Txt>
    </View>
  );
}

/** Renders queued offline messages inside a conversation with clear states, photo previews and safe actions. */
export function OfflineQueueList({
  w,
  now,
  items,
  onSendNow,
  onEdit,
  onRemove,
}: {
  w: Words;
  now: number;
  items: OfflineMessage[];
  onSendNow: (id: string) => void;
  onEdit: (item: OfflineMessage) => void;
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  const q = w.offlineQueue;

  return (
    <View style={{ gap: 12 }}>
      {items.map((item) => {
        const editable = isEditableOfflineStatus(item.status);
        const age = formatAge(item.createdAt, now, w);
        const cardStyle =
          item.status === 'pending'
            ? s.pending
            : item.status === 'needs_confirm'
              ? s.stale
              : item.status === 'sending'
                ? s.sending
                : item.status === 'sent'
                  ? s.sent
                  : s.rejected;

        const statusLabel =
          item.status === 'pending'
            ? q.waiting
            : item.status === 'needs_confirm'
              ? q.staleTitle
              : item.status === 'sending'
                ? item.attachments.some((a) => !a.remotePath)
                  ? q.sendingPhoto
                  : q.sending
                : item.status === 'sent'
                  ? q.sent
                  : q.rejected;

        const statusColor =
          item.status === 'pending' || item.status === 'needs_confirm'
            ? C.waiting
            : item.status === 'sending'
              ? C.accentText
              : item.status === 'sent'
                ? C.plusText
                : C.minusText;

        const rejectReason =
          item.status === 'rejected'
            ? (item.rejectCode ? q.reasons[item.rejectCode] : null) || item.lastError || q.reasons.unknown
            : null;

        return (
          <View key={item.clientMessageId} style={[s.bubble, cardStyle]}>
            <View style={s.statusRow}>
              <View style={s.badge}>
                {item.status === 'sending' ? (
                  <Spinner size={14} color={C.accent} />
                ) : (
                  <Icon
                    d={item.status === 'sent' ? ICON.check : item.status === 'rejected' ? ICON.close : ICON.clock}
                    size={15}
                    color={statusColor}
                  />
                )}
                <Txt size="xs" color={statusColor} style={STRONG}>{statusLabel}</Txt>
              </View>
              <Txt size="xs" muted style={NUMBERS}>{age}</Txt>
            </View>

            {item.text ? <Txt selectable>{item.text}</Txt> : null}

            {item.attachments.length ? (
              <View style={s.attachments}>
                {item.attachments.map((att) => (
                  <View key={att.localId} style={s.attChip}>
                    {att.isImage && att.localUri ? (
                      <Image source={{ uri: att.localUri }} accessibilityLabel={att.name} style={s.thumb} />
                    ) : (
                      <Icon d={ICON.file} size={16} color={C.muted} />
                    )}
                    <View style={{ flexShrink: 1, minWidth: 0 }}>
                      <Txt size="xs" one style={MEDIUM}>{att.name}</Txt>
                      <Txt size="xs" muted one>{q.savedOnPhone}</Txt>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {item.status === 'needs_confirm' ? <Txt size="xs" muted>{q.staleNote}</Txt> : null}
            {item.status === 'sending' ? <Txt size="xs" muted>{q.lockedInFlight}</Txt> : null}

            {rejectReason ? (
              <View style={s.reasonBox}>
                <Txt size="xs">{rejectReason}</Txt>
              </View>
            ) : null}

            {editable ? (
              <View style={s.actions}>
                {item.status === 'needs_confirm' ? (
                  <Act kind="main" label={q.sendNow} onPress={() => onSendNow(item.clientMessageId)} />
                ) : null}
                {item.status === 'rejected' ? (
                  <Act kind="main" label={q.retry} onPress={() => onSendNow(item.clientMessageId)} />
                ) : null}
                <Act label={q.edit} onPress={() => onEdit(item)} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={item.status === 'needs_confirm' ? q.discard : q.remove}
                  onPress={() => onRemove(item.clientMessageId)}
                  style={({ pressed }) => [s.dangerBtn, pressed && { opacity: 0.7 }]}
                >
                  <Txt size="sm" color={C.minusText} style={MEDIUM}>
                    {item.status === 'needs_confirm' ? q.discard : q.remove}
                  </Txt>
                </Pressable>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  stripWrap: { gap: 6 },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.waitingEdge,
    backgroundColor: C.waitingTint,
  },
  platformNote: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.rail,
  },
  safety: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.waitingEdge,
    backgroundColor: C.waitingTint,
  },
  bubble: {
    alignSelf: 'flex-end',
    width: '90%',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderBottomRightRadius: 4,
    borderWidth: 1,
  },
  pending: {
    borderStyle: 'dashed',
    borderColor: C.waitingEdge,
    backgroundColor: C.waitingTint,
  },
  stale: {
    borderColor: C.waitingLine,
    borderTopWidth: 2,
    backgroundColor: C.waitingTint,
  },
  sending: {
    borderColor: C.accent,
    backgroundColor: C.tint,
  },
  sent: {
    borderColor: C.doneEdge,
    backgroundColor: C.said,
  },
  rejected: {
    borderColor: C.minusEdge,
    backgroundColor: C.minusTint,
  },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  attChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.p0,
    maxWidth: '100%',
  },
  thumb: { width: 36, height: 36, borderRadius: 6 },
  reasonBox: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.minusEdge,
    backgroundColor: C.p0,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  dangerBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.minusEdge,
    backgroundColor: C.p0,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
