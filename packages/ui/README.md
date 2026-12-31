# @desk2/ui

Prywatny pakiet komponentów React 19 dla Vite. Eksportuje źródła TypeScript i CSS. Do działania nie wymaga Tailwinda, routera, Tauri ani dostawcy tłumaczeń.

## Podłączenie

W monorepo dodaj `"@desk2/ui": "workspace:*"` w zależnościach aplikacji i uruchom `pnpm install`. Desk ma ten wpis i ładuje arkusze osobno w swojej kolejności. W innym projekcie React 19 z React DOM 19 uruchom w repo Deska `pnpm -C packages/ui standalone`, a w projekcie docelowym `pnpm add /pełna/ścieżka/do/packages/ui/dist`. Możesz też skopiować ten katalog do projektu i zainstalować go przez `file:`. Zawiera czysty moduł stanów i kolorów awatarów współdzielony w repo z telefonem. Nie wymaga instalacji prywatnego pakietu protokołu.

W nowej aplikacji zaimportuj style raz. Na elemencie `html` ustaw np. `data-theme="obsidian"`. Arkusz zbiorczy ustawia też wygląd `body`, przycisków, pól i fokusu. Dla samych zmiennych użyj `@desk2/ui/styles/tokens.css`. Desk ładuje m.in. `@desk2/ui/styles/kit-coss.css` i `@desk2/ui/styles/motion.css`. Dla identycznej typografii załaduj Inter i JetBrains Mono.

```tsx
import "@desk2/ui/styles";
import { AgentAvatar, BranchThread, Button, ThreadRow, Tooltips } from "@desk2/ui";

export function Tasks({ onNew }: { onNew: () => void }) {
  return (
    <div className="desk-ui">
      <Button variant="primary" onClick={onNew}>Nowa</Button>
      <BranchThread>
        <ThreadRow agent="claude" status="working" more>
          <AgentAvatar id="claude" state="working" /> Pracuje
        </ThreadRow>
        <ThreadRow depth={1}>Przegląd zmian</ThreadRow>
      </BranchThread>
      <Tooltips />
    </div>
  );
}
```

## Katalog

- **Tafla** — `Button`, `IconButton`, `SplitButton`, `ViewMenu`, `Dialog`, `DialogHead`, `DialogFoot`, `Input` / `Field`, `Textarea`, `Check`, `Label`, `Switch`, `Tabs`, `Seg`, `Chip`, `Badge`, `Surface`, `Card`, `CardHeader`, `CardTitle`, `CardContent`, `Kbd`, `Tooltips`, `Toast`, `ToastProvider`, `useToast`. Do `SplitButton` przekaż `label`, `onClick` i `items` z polami `label` i `onSelect`. W `ViewMenu` ustaw `link` i `onSettings`, aby pokazać przejście do ustawień.
- **Stworki** — `AgentAvatar`, `avatarForms`, `avatarToneStyle`, `AVATAR_STATES`. Opcjonalne `startBotEyes()` zwraca funkcję sprzątającą.
- **Zorza i Poświata** — `Composer`, `ComposerLight`, `ComposerWork`, `ComposerCaption`, `UserMessageText`. Własne pole tekstowe włóż do `Composer` z `state`. Tekst wiadomości umieść w `.dc-talk .bubble.say`.
- **Nić i Latarnia** — `WorkTrail`, `HelperBranch`, `PlanRail`, `ContextCells`, `CondensedBar`, `Mark`, `Sign`, `ConsentCard`, `ConsentAnswer`, `WaitingList`, `WaitingCard`. Gospodarz przekazuje pełną treść zgody i obsługuje jej wynik.
- **Latarenki** — `NoticeCard` z `tone` równym `wait`, `bad` lub `ok`, nazwą w `name`, treścią jako `children` i opcjonalnymi akcjami w `tools`.
- **Gałązka i Nić dnia** — `BranchThread`, `ThreadRow`, `DayThread`, `DaySection`, `DayHeading`, `DayList`, `DayRow`. Wewnątrz `DayThread` umieść `DaySection` z `heading` oraz `DayList` z wierszami `DayRow`.

Motywy do wyboru to `obsidian`, `zorza`, `zachod`, `glebia`, `neon`, `tokyo`, `las`, `grafit`, `light`, `mgla`, `sakura` i `kontrast`.

Napisy i akcje podaje aplikacja. Komponenty z domyślnymi polskimi tekstami przyjmują funkcję `tr` lub osobne etykiety. `Tooltips` montuj raz. Odczytuje atrybuty `title` z całego dokumentu.
