import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import {
  formatSecretRemaining,
  type ChatSecretMeta,
  type ChatSecretState,
  type DetectedSecret,
} from '@desk2/protocol';
import { C, Icon, ICON, MEDIUM, STRONG, themed } from './ui';
import { TOUCH, Txt } from './chatKit';

export function MobileSecretSheet({
  open,
  initialName = '',
  initialValue = '',
  busy = false,
  saveError = '',
  onClose,
  onSubmit,
}: {
  open: boolean;
  initialName?: string;
  initialValue?: string;
  busy?: boolean;
  saveError?: string;
  onClose: () => void;
  onSubmit: (label: string, value: string) => void | Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [value, setValue] = useState(initialValue);
  const [showValue, setShowValue] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const submit = async () => {
    const cleanName = name.trim();
    const cleanVal = value.trim();
    if (!cleanName || !cleanVal) {
      setError('Podaj nazwę i wartość sekretu.');
      return;
    }
    setError('');
    await onSubmit(cleanName, cleanVal);
    // Wartość znika z pamięci pola natychmiast po wysłaniu do komputera.
    setValue('');
  };

  return (
    <View style={s.sheet}>
      <View style={s.head}>
        <Txt size="md" style={STRONG}>Dodaj sekret dla agenta</Txt>
        <Pressable accessibilityRole="button" accessibilityLabel="Zamknij" onPress={onClose} style={s.tap}>
          <Icon d={ICON.close} size={20} color={C.muted} />
        </Pressable>
      </View>

      {saveError || error ? (
        <View style={s.errBox} accessibilityRole="alert">
          <Txt size="sm" color={C.minusText}>{saveError || error}</Txt>
        </View>
      ) : null}

      <TextInput
        value={name}
        onChangeText={setName}
        placeholder="Nazwa (np. STRIPE_TEST_KEY)"
        placeholderTextColor={C.muted}
        accessibilityLabel="Nazwa sekretu"
        style={s.input}
      />
      <View style={s.row}>
        <TextInput
          value={value}
          onChangeText={setValue}
          secureTextEntry={!showValue}
          placeholder="Wartość (zasłonięta)"
          placeholderTextColor={C.muted}
          accessibilityLabel="Wartość sekretu"
          style={[s.input, { flex: 1 }]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showValue ? 'Ukryj wartość' : 'Pokaż wartość'}
          onPress={() => setShowValue((v) => !v)}
          style={s.tap}
        >
          <Txt size="sm" muted>{showValue ? 'Ukryj' : 'Pokaż'}</Txt>
        </Pressable>
      </View>

      <Txt size="sm" muted>
        Wartość trafi wyłącznie do prywatnego pliku na połączonym komputerze (znika po 24h albo po usunięciu znaczka).
      </Txt>

      <View style={s.actions}>
        <Pressable accessibilityRole="button" onPress={onClose} disabled={busy} style={s.btnQuiet}>
          <Txt size="sm" muted style={MEDIUM}>Anuluj</Txt>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => void submit()} disabled={busy} style={s.btnPrimary}>
          <Txt size="sm" color={C.ink} style={STRONG}>Dodaj sekret</Txt>
        </Pressable>
      </View>
    </View>
  );
}

export function MobileSecretPill({
  secret,
  mode,
  state = 'active',
  onRemove,
}: {
  secret: Pick<ChatSecretMeta, 'id' | 'label' | 'expiresAtMs' | 'revoked'>;
  mode: 'draft' | 'sent';
  state?: ChatSecretState;
  onRemove?: (id: string) => void;
}) {
  const effective: ChatSecretState = secret.revoked ? 'revoked' : state;
  const inactive = effective !== 'active';
  const meta =
    mode === 'draft'
      ? 'lokalnie · 24h'
      : effective === 'revoked'
        ? 'Usunięto'
        : effective === 'expired'
          ? 'Wygasł (24h)'
          : effective === 'missing'
            ? 'Niedostępny'
            : `wygasa za ${formatSecretRemaining(secret.expiresAtMs)}`;

  return (
    <View style={[s.pill, inactive && s.pillInactive]}>
      <Txt size="sm" style={STRONG} one>{secret.label}</Txt>
      <Txt size="sm" muted one>· {meta}</Txt>
      {!inactive && onRemove ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={mode === 'draft' ? `Usuń ${secret.label}` : 'Usuń teraz'}
          onPress={() => onRemove(secret.id)}
          style={s.pillTap}
        >
          <Txt size="sm" color={C.minusText}>{mode === 'draft' ? '×' : 'Usuń teraz'}</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

export function MobileSecretDetectBar({
  detected,
  onSavePrivately,
  onDismiss,
}: {
  detected: DetectedSecret | null;
  onSavePrivately: (detected: DetectedSecret) => void;
  onDismiss: () => void;
}) {
  if (!detected) return null;
  return (
    <View style={s.detect}>
      <Txt size="sm" style={STRONG}>Wykryto klucz — zapisać prywatnie?</Txt>
      <View style={s.actions}>
        <Pressable accessibilityRole="button" onPress={onDismiss} style={s.btnQuiet}>
          <Txt size="sm" muted>Zostaw w tekście</Txt>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => onSavePrivately(detected)} style={s.btnPrimary}>
          <Txt size="sm" color={C.ink} style={STRONG}>Zapisz prywatnie</Txt>
        </Pressable>
      </View>
    </View>
  );
}

const s = themed(() =>
  StyleSheet.create({
    sheet: { padding: 16, gap: 12, backgroundColor: C.p1, borderTopWidth: 1, borderColor: C.line },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    input: {
      minHeight: TOUCH,
      paddingHorizontal: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: C.line,
      backgroundColor: C.bg,
      color: C.text,
      fontSize: 14,
    },
    tap: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
    errBox: { padding: 10, borderRadius: 10, backgroundColor: C.p2 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    btnQuiet: { minHeight: TOUCH, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 10 },
    btnPrimary: {
      minHeight: TOUCH,
      paddingHorizontal: 16,
      justifyContent: 'center',
      borderRadius: 10,
      backgroundColor: C.cta,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 36,
      paddingHorizontal: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: C.line,
      backgroundColor: C.p1,
    },
    pillInactive: { opacity: 0.7 },
    pillTap: { minHeight: 32, minWidth: 32, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
    detect: {
      padding: 12,
      gap: 8,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.line,
      backgroundColor: C.p1,
    },
  }),
);
