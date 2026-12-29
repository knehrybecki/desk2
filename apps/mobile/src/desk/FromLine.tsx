import { View } from 'react-native';
import type { From, Os } from './useOthers';
import { C, Icon, ICON, STRONG, T } from './ui';

export const iconOf = (os?: Os) => (os === 'windows' ? ICON.monitor : os === 'linux' ? ICON.server : ICON.laptop);

/** From which computer a request comes: it stands above what is asked. With one computer there is nothing to say. */
export const FromLine = ({ from }: { from?: From }) => (from ? (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
    <Icon d={iconOf(from.os)} size={16} color={C.muted} />
    <T look="sm" muted numberOfLines={2} style={{ flexShrink: 1, ...STRONG }}>{from.name}</T>
  </View>
) : null);
