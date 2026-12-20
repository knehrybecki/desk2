import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveSessionContent, type LiveSessionState } from '../components/LiveSessionContent';
import { ChatTab } from '../components/ChatTab';
import { DotsIcon, GitBranchIcon, PlusIcon } from '../components/Icons';
import { HeaderIconButton, ScreenHeader } from '../components/ScreenHeader';
import { TerminalTab } from '../components/TerminalTab';
import { formatString, useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type {
  ChatMessage,
  HostDescriptor,
  HostRouteDisplay,
  PermModeId,
  SessionTabItem,
  TermLine,
  WorkedToolItem,
} from '../types';

interface SessionScreenProps {
  liveSession?: LiveSessionState;
  tabs: SessionTabItem[];
  activeTab: number;
  onSelectTab: (idx: number) => void;
  onNewTab: () => void;
  activeHost: HostDescriptor;
  route: HostRouteDisplay;
  onBack: () => void;
  onOpenHostSheet: () => void;
  onOpenChanges: () => void;
  onOpenMore: () => void;
  workedOpen: boolean;
  workedTools: WorkedToolItem[];
  onToggleWorked: () => void;
  claudeMsgs: ChatMessage[];
  codexMsgs: ChatMessage[];
  draft: string;
  onChangeDraft: (text: string) => void;
  replying: boolean;
  listening: boolean;
  activeModelName: string;
  permId: PermModeId;
  onOpenPlus: () => void;
  onOpenModel: () => void;
  onToggleDictate: () => void;
  onSend: () => void;
  termLog: TermLine[];
  termInput: string;
  termCtrl: boolean;
  onChangeTermInput: (text: string) => void;
  onSubmitTerm: () => void;
  onPressTermKey: (label: string) => void;
  onPressLocalhost: () => void;
}

/** Hero live session view matching `isSesja` in Telefon.dc.html. */
export function SessionScreen({
  liveSession,
  tabs,
  activeTab,
  onSelectTab,
  onNewTab,
  activeHost,
  route,
  onBack,
  onOpenHostSheet,
  onOpenChanges,
  onOpenMore,
  workedOpen,
  workedTools,
  onToggleWorked,
  claudeMsgs,
  codexMsgs,
  draft,
  onChangeDraft,
  replying,
  listening,
  activeModelName,
  permId,
  onOpenPlus,
  onOpenModel,
  onToggleDictate,
  onSend,
  termLog,
  termInput,
  termCtrl,
  onChangeTermInput,
  onSubmitTerm,
  onPressTermKey,
  onPressLocalhost,
}: SessionScreenProps) {
  const { theme } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: theme.canvas }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={0}
    >
      <ScreenHeader
        title={liveSession?.title ?? "webhook-retry"}
        onBack={onBack}
        backLabel={t.backToStart}
        onSubtitlePress={onOpenHostSheet}
        subtitle={
          <>
            <View style={[styles.dot, { backgroundColor: liveSession && route.lat === '-' ? theme.fgSubtle : theme.emerald }]} />
            <Text
              style={[styles.subTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
              numberOfLines={1}
            >
              {formatString(t.sessionSub, {
                n: tabs.length,
                host: activeHost.name,
                lat: route.lat,
              })}
            </Text>
          </>
        }
        right={
          <>
            <HeaderIconButton
              onPress={onOpenChanges}
              accessibilityLabel={t.gitChangesAria}
              count={liveSession ? undefined : 3}
            >
              <GitBranchIcon size={16} color={theme.fg} />
            </HeaderIconButton>
            <HeaderIconButton
              onPress={onOpenMore}
              accessibilityLabel={t.moreOptionsAria}
            >
              <DotsIcon size={16} color={theme.fg} />
            </HeaderIconButton>
          </>
        }
      />

      {/* Session tabs */}
      <View
        style={[
          styles.tabsWrap,
          { backgroundColor: theme.rail, borderBottomColor: theme.hairline },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.tabsRow,
            {
              paddingLeft: insets.left,
              paddingRight: insets.right,
            },
          ]}
        >
          {tabs.map((tab, idx) => {
            const on = idx === activeTab;
            return (
              <Pressable
                key={tab.slug}
                onPress={() => onSelectTab(idx)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[
                  styles.tab,
                  {
                    borderBottomColor: on ? theme.fg : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.tabTxt,
                    {
                      color: on ? theme.fg : theme.fgMuted,
                      fontWeight: on ? '600' : '500',
                      fontFamily: FONTS.sans,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            onPress={onNewTab}
            accessibilityRole="button"
            accessibilityLabel={t.newTabAria}
            style={styles.tabAdd}
          >
            <PlusIcon size={15} color={theme.fgSubtle} strokeWidth={2} />
          </Pressable>
        </ScrollView>
      </View>

      {liveSession ? (
        <LiveSessionContent session={liveSession} draft={draft} onChangeDraft={onChangeDraft} onSend={onSend} />
      ) : activeTab === 2 ? (
        <TerminalTab
          lines={termLog}
          input={termInput}
          ctrlActive={termCtrl}
          onChangeInput={onChangeTermInput}
          onSubmitCommand={onSubmitTerm}
          onPressKey={onPressTermKey}
          onPressLocalhost={onPressLocalhost}
        />
      ) : (
        <ChatTab
          mode={activeTab === 1 ? 'codex' : 'claude'}
          workedOpen={workedOpen}
          workedTools={workedTools}
          onToggleWorked={onToggleWorked}
          messages={activeTab === 1 ? codexMsgs : claudeMsgs}
          draft={draft}
          onChangeDraft={onChangeDraft}
          replying={replying}
          listening={listening}
          activeModelName={activeModelName}
          permId={permId}
          onOpenPlus={onOpenPlus}
          onOpenModel={onOpenModel}
          onToggleDictate={onToggleDictate}
          onSend={onSend}
        />
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  subTxt: {
    fontSize: 12,
    lineHeight: 15,
  },
  tabsWrap: {
    height: 38,
    borderBottomWidth: 1,
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: 38,
  },
  tab: {
    minWidth: 96,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
  },
  tabTxt: {
    fontSize: 14,
  },
  tabAdd: {
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
