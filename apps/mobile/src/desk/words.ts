const pl = {
  helloTitle: 'Twój komputer w telefonie',
  helloText: 'Rozmawiaj z agentami, zatwierdzaj ich pytania i steruj komputerem, gdy nie ma Cię przy biurku.',
  helloHint: 'Na komputerze otwórz w Desku Ustawienia, Zdalnie i telefon. Zobaczysz tam kod.',
  pasteLink: 'Wklej link', linkField: 'Link z komputera', back: 'Wstecz', close: 'Zamknij',

  connectTo: (name: string) => `Połączyć z ${name}?`, theComputer: 'komputerem',
  connectText: 'Ten telefon dostanie pełny dostęp do komputera. Możesz to zmienić w każdej chwili.',
  connect: 'Połącz', connecting: 'Łączenie…',
  accessTitle: 'Dostęp tego telefonu',
  accessText: 'Tutaj możesz odebrać telefonowi prawa. Włączysz je z powrotem w Desku na komputerze, w Ustawieniach, Zdalnie i telefon.',
  rights: {
    sessions: ['Sesje i terminal', 'Czytanie, pisanie i nowe sesje'],
    approvals: ['Zgody', 'Odpowiadanie na pytania agentów'],
    screen: ['Ekran, mysz i klawiatura', 'Podgląd i sterowanie na żywo'],
    power: ['Zasilanie', 'Usypianie, blokada i włączanie ekranu'],
    files: ['Pliki i schowek', 'Pobieranie i wysyłanie'],
  } as Record<'sessions' | 'approvals' | 'screen' | 'power' | 'files', [string, string]>,
  fullAccess: 'Pełny', partAccess: 'Częściowy',

  tabSessions: 'Sesje', tabBots: 'Boty', tabComputer: 'Komputer', tabUsage: 'Zużycie', tabMore: 'Więcej', mainScreens: 'Główne ekrany',
  search: 'Szukaj', searchField: 'Szukaj sesji', newSession: 'Nowa sesja',
  connected: (name: string) => `${name}, połączony`, offline: (name: string) => `${name}, brak połączenia`, reaching: 'Łączenie z komputerem…',
  waiting: 'Czekają na Ciebie', working: 'Pracują', ready: 'Gotowe',
  noSessions: 'Nie ma otwartych sesji. Zacznij nową przyciskiem z plusem.', nothingFound: 'Nic nie pasuje.',
  isWorking: 'Pracuje', isWaiting: 'Czeka na Ciebie', isReady: 'Gotowe', isClosed: 'Zakończona',
  now: 'teraz', minutes: (n: number) => `${n} min`, hours: (n: number) => `${n} h`, yesterday: 'wczoraj',

  waitCount: (n: number) => `Czekają na Ciebie: ${n}`,
  more: 'Więcej', openTabs: 'Otwarte karty', newTab: 'Nowa karta', backToSessions: 'Wróć do sesji',
  worked: (t: string) => `Pracował ${t}`, working1: 'Pracuje', seconds: (n: number) => `${n} s`,
  changedFiles: (n: number) => (n === 1 ? 'Zmienił 1 plik' : `Zmienił ${n} ${plural(n)}`),
  andOthers: (name: string, n: number) => (n === 0 ? name : `${name} i ${n} ${n === 1 ? 'inny' : n % 10 > 1 && n % 10 < 5 && (n < 10 || n > 20) ? 'inne' : 'innych'}`),
  files: (n: number) => (n === 1 ? '1 plik' : `${n} ${plural(n)}`),
  earlier: 'Pokaż wcześniejsze', cut: 'Starsze wiadomości są na komputerze.',
  chatEmpty: 'Napisz, co agent ma zrobić.', chatNone: 'Ta sesja nie ma jeszcze rozmowy. Zobacz ją w terminalu.',
  ask: 'Zapytaj o cokolwiek', message: 'Wiadomość', send: 'Wyślij', sending: 'Wysyłanie…', addFile: 'Dodaj plik lub zdjęcie', voiceCall: 'Rozmowa głosowa',
  dictate: 'Dyktuj', stopDictation: 'Zatrzymaj dyktowanie',
  photo: 'Zdjęcie',camera: 'Zrób zdjęcie', document: 'Plik', attach: 'Dodaj', removeFile: (name: string) => `Usuń ${name}`,
  tooLarge: 'Plik może mieć najwyżej 40 MB.', cameraDenied: 'Desk nie ma zgody na aparat. Włącz ją w ustawieniach telefonu.',
  wants: (agent: string) => `${agent} prosi o zgodę`, reject: 'Odrzuć', allow: 'Zezwól', allowed: 'Zezwolono', rejected: 'Odrzucono',
  waitsInTerminal: 'Agent czeka na odpowiedź. Wybór z listy zrobisz w terminalu.', showTerminal: 'Pokaż terminal', showChat: 'Pokaż rozmowę',
  fileChanges: 'Zmiany w plikach', noChanges: 'Agent nie zmienił jeszcze plików.',
  stopAgent: 'Zatrzymaj agenta', stopped: 'Agent zatrzymany', closeSession: 'Zamknij sesję', closeAsk: 'Zamknąć tę sesję?',
  closeText: 'Agent przestanie pracować. Zmiany w plikach zostaną.', cancel: 'Anuluj',
  model: 'Model i uprawnienia', modelOther: 'Model tego agenta zmienisz w terminalu.', modelUnknown: 'Model',
  models: { opus: 'Najlepszy do trudnych zadań', sonnet: 'Szybszy, na co dzień', haiku: 'Najszybszy' } as Record<string, string>,
  modelSent: (name: string) => `Zmieniam model na ${name}`,
  permission: { ask: 'Pyta', edits: 'Edycje', auto: 'Auto', yolo: 'Pełny' } as Record<string, string>,
  permissionLong: { ask: 'Pytaj o zgodę', edits: 'Sam zmienia pliki', auto: 'Automatycznie', yolo: 'Pełny dostęp' } as Record<string, string>,
  permissionNote: 'Zmienisz to w Desku na komputerze.',
  effort: { low: 'niski', medium: 'średni', high: 'wysoki', xhigh: 'bardzo wysoki', max: 'maksymalny' } as Record<string, string>,

  command: 'Wpisz polecenie', commandLabel: 'Polecenie', run: 'Uruchom', terminal: 'Terminal', noOutput: 'Terminal jest pusty.',
  keys: { Escape: 'Escape', Tab: 'Tab', Ctrl: 'Control', Up: 'Strzałka w górę', Down: 'Strzałka w dół', Left: 'Strzałka w lewo', Right: 'Strzałka w prawo' } as Record<string, string>,

  noBots: 'Nie masz jeszcze botów. Dodasz je w Desku na komputerze.', botRunning: 'Pracuje', botFailed: 'Nie udało się', botSkipped: 'Pominięte uruchomienie', botNever: 'Jeszcze nie działał',
  runNow: 'Uruchom teraz', botStarted: 'Bot zaczyna pracę',

  hours5: '5 godzin', week: 'Tydzień', left: (n: number) => `zostało ${n}%`, resets: (when: string) => `odnowi się ${when}`, noUsage: 'Nie ma jeszcze danych o zużyciu. Pojawią się, gdy agent popracuje.',
  account: 'Konto główne',

  control: 'Steruj ekranem', openScreen: 'Otwórz ekran komputera', on: 'Włączony', battery: (n: number) => `${n}% baterii`, charging: (n: number) => `${n}% baterii, ładuje się`,
  deskLocked: 'Desk jest zablokowany. Odblokuj go na komputerze, aby zobaczyć sesje i ekran.',
  screenOn: 'Włącz ekran', lock: 'Zablokuj', sleep: 'Uśpij', filesTile: 'Pliki', clipboard: 'Schowek',
  screenOnDone: 'Ekran się włącza', lockDone: 'Komputer zablokowany', sleepAsk: 'Uśpić komputer?', sleepText: 'Agenci przestaną pracować, dopóki komputer się nie obudzi.',
  always: 'Zawsze dostępny', alwaysNote: 'Ekran może zgasnąć, ale komputer nie zaśnie, gdy jest podłączony do prądu.',
  noScreenRight: 'Ten telefon nie ma dostępu do ekranu. Włącz go w Desku na komputerze.',
  noScreenPermission: 'Na komputerze zezwól Deskowi na nagrywanie ekranu i dostępność.',
  noRight: 'Ten telefon nie ma tego prawa. Włącz je w Desku na komputerze, w Ustawieniach, Zdalnie i telefon.',

  sleeps: (name: string) => `${name} śpi`, silent: (name: string) => `${name} nie odpowiada`,
  seen: (when: string) => `Ostatnio widziany: ${when}.`, silentText: 'Komputer śpi albo nie ma internetu.',
  wake: 'Obudź', waking: 'Budzę komputer…', wakingText: 'To zwykle trwa kilka sekund.', lastSessions: 'Pokaż ostatnie sesje',
  wakeNote: 'Budzenie działa w tej samej sieci Wi-Fi. Jeśli wychodzisz z domu, włącz wcześniej „Zawsze dostępny”.',
  wakeFailed: 'Komputer się nie obudził. Sprawdź, czy telefon jest w tej samej sieci Wi-Fi.', noAddress: 'Telefon nie zna jeszcze adresu tego komputera. Połącz się z nim raz, gdy jest włączony.',

  endControl: 'Zakończ sterowanie', controlling: 'Sterujesz ekranem', fullScreen: 'Obróć na cały ekran', leaveFull: 'Wyjdź z całego ekranu',
  pad: 'Gładzik: przesuń palcem, aby ruszyć kursorem', padText: 'Przesuń palcem, aby ruszyć kursorem. Dotknij, aby kliknąć. Dwa palce przewijają.',
  leftButton: 'Lewy przycisk', rightButton: 'Prawy przycisk', typeThere: 'Pisz na komputerze', typeLabel: 'Tekst do wpisania na komputerze',

  noFiles: 'Ten folder jest pusty.', cutFiles: 'Pokazuję pierwsze 500 pozycji.', binary: 'Tego pliku nie da się pokazać na telefonie.', cutFile: 'Pokazuję początek pliku.', copy: 'Kopiuj', copied: 'Skopiowano',
  onComputer: 'Na komputerze', emptyClipboard: 'Schowek komputera jest pusty albo jest w nim obraz.', copyToPhone: 'Skopiuj na telefon', sendClipboard: 'Wyślij schowek telefonu', clipboardSent: 'Schowek jest na komputerze', phoneClipboardEmpty: 'Schowek telefonu jest pusty.',

  project: 'Projekt', agent: 'Agent', computer: 'Komputer', branch: 'Gałąź', projectFolder: 'w folderze projektu', newCopy: 'nowa kopia', newCopyNote: 'Agent pracuje na osobnej gałęzi', projectFolderNote: 'Agent pracuje na tych samych plikach co Ty',
  choose: 'Wybierz', task: 'Co agent ma zrobić?', start: 'Zacznij', starting: 'Zaczynam…', loading: 'Wczytywanie…',

  notifications: 'Powiadomienia', newCount: (n: number) => (n === 0 ? 'Nic nowego' : `Nowe: ${n}`), talk: 'Rozmowa z agentem',
  connectedComputer: 'Połączony komputer', changeComputer: 'Połącz inny komputer', settings: 'Ustawienia', language: 'Język', phoneNotifications: 'Powiadomienia z Deska',
  phoneNotificationsNote: 'Prośby o zgodę, połączenia i odpowiedzi botów, gdy aplikacja działa w tle.',
  disconnect: 'Rozłącz komputer', disconnectAsk: 'Rozłączyć ten komputer?', disconnectText: 'Aby połączyć go ponownie, zeskanujesz nowy kod.', version: (v: string) => `Desk ${v}`,

  notPaired: 'Ten telefon nie jest już połączony z komputerem. Połącz go ponownie w „Więcej”.', stale: 'Treść prośby się zmieniła. Przeczytaj ją jeszcze raz.',
  noDictation: 'Dyktowanie nie działa. Sprawdź zgodę na mikrofon w ustawieniach telefonu.',
  oldDesk: 'Ta funkcja wymaga nowszego Deska na komputerze.', failed: (e: string) => `Nie udało się: ${e}`, noConnection: 'Brak połączenia z komputerem.',
};

function plural(n: number): string {
  return n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? 'pliki' : 'plików';
}

export type Words = typeof pl;

const en: Words = {
  helloTitle: 'Your computer in your phone',
  helloText: 'Talk to your agents, approve their requests and control the computer when you are away from your desk.',
  helloHint: 'On the computer, open Settings, Remote and phone in Desk. You will see a code there.',
  pasteLink: 'Paste a link', linkField: 'Link from the computer', back: 'Back', close: 'Close',

  connectTo: (name) => `Connect to ${name}?`, theComputer: 'the computer',
  connectText: 'This phone will get full access to the computer. You can change that at any time.',
  connect: 'Connect', connecting: 'Connecting…',
  accessTitle: 'Access of this phone',
  accessText: 'Here you can take rights away from the phone. Turn them back on in Desk on the computer, in Settings, Remote and phone.',
  rights: {
    sessions: ['Sessions and terminal', 'Reading, writing and new sessions'],
    approvals: ['Approvals', 'Answering what agents ask'],
    screen: ['Screen, mouse and keyboard', 'Live view and control'],
    power: ['Power', 'Sleep, lock and turning the screen on'],
    files: ['Files and clipboard', 'Getting and sending'],
  },
  fullAccess: 'Full', partAccess: 'Partial',

  tabSessions: 'Sessions', tabBots: 'Bots', tabComputer: 'Computer', tabUsage: 'Usage', tabMore: 'More', mainScreens: 'Main screens',
  search: 'Search', searchField: 'Search sessions', newSession: 'New session',
  connected: (name) => `${name}, connected`, offline: (name) => `${name}, not connected`, reaching: 'Connecting to the computer…',
  waiting: 'Waiting for you', working: 'Working', ready: 'Done',
  noSessions: 'No open sessions. Start one with the plus button.', nothingFound: 'Nothing matches.',
  isWorking: 'Working', isWaiting: 'Waiting for you', isReady: 'Done', isClosed: 'Ended',
  now: 'now', minutes: (n) => `${n} min`, hours: (n) => `${n} h`, yesterday: 'yesterday',

  waitCount: (n) => `Waiting for you: ${n}`,
  more: 'More', openTabs: 'Open tabs', newTab: 'New tab', backToSessions: 'Back to sessions',
  worked: (t) => `Worked for ${t}`, working1: 'Working', seconds: (n) => `${n} s`,
  changedFiles: (n) => (n === 1 ? 'Changed 1 file' : `Changed ${n} files`),
  andOthers: (name, n) => (n === 0 ? name : `${name} and ${n} more`),
  files: (n) => (n === 1 ? '1 file' : `${n} files`),
  earlier: 'Show earlier', cut: 'Older messages are on the computer.',
  chatEmpty: 'Write what the agent should do.', chatNone: 'This session has no conversation yet. See it in the terminal.',
  ask: 'Ask anything', message: 'Message', send: 'Send', sending: 'Sending…', addFile: 'Add a file or a photo', voiceCall: 'Voice call',
  dictate: 'Dictate', stopDictation: 'Stop dictation',
  photo: 'Photo',camera: 'Take a photo', document: 'File', attach: 'Add', removeFile: (name) => `Remove ${name}`,
  tooLarge: 'A file can have at most 40 MB.', cameraDenied: 'Desk may not use the camera. Allow it in the phone settings.',
  wants: (agent) => `${agent} asks for approval`, reject: 'Reject', allow: 'Allow', allowed: 'Allowed', rejected: 'Rejected',
  waitsInTerminal: 'The agent waits for an answer. Choose from its list in the terminal.', showTerminal: 'Show the terminal', showChat: 'Show the conversation',
  fileChanges: 'File changes', noChanges: 'The agent has not changed any files yet.',
  stopAgent: 'Stop the agent', stopped: 'Agent stopped', closeSession: 'Close the session', closeAsk: 'Close this session?',
  closeText: 'The agent will stop working. File changes stay.', cancel: 'Cancel',
  model: 'Model and permissions', modelOther: 'Change the model of this agent in the terminal.', modelUnknown: 'Model',
  models: { opus: 'Best for hard tasks', sonnet: 'Faster, for every day', haiku: 'The fastest' },
  modelSent: (name) => `Changing the model to ${name}`,
  permission: { ask: 'Asks', edits: 'Edits', auto: 'Auto', yolo: 'Full' },
  permissionLong: { ask: 'Ask for approval', edits: 'Edits files on its own', auto: 'Automatic', yolo: 'Full access' },
  permissionNote: 'Change it in Desk on the computer.',
  effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'very high', max: 'maximum' },

  command: 'Type a command', commandLabel: 'Command', run: 'Run', terminal: 'Terminal', noOutput: 'The terminal is empty.',
  keys: { Escape: 'Escape', Tab: 'Tab', Ctrl: 'Control', Up: 'Up arrow', Down: 'Down arrow', Left: 'Left arrow', Right: 'Right arrow' },

  noBots: 'You have no bots yet. Add them in Desk on the computer.', botRunning: 'Working', botFailed: 'Failed', botSkipped: 'Run skipped', botNever: 'Has not run yet',
  runNow: 'Run now', botStarted: 'The bot is starting',

  hours5: '5 hours', week: 'Week', left: (n) => `${n}% left`, resets: (when) => `resets ${when}`, noUsage: 'No usage data yet. It appears once an agent has worked.',
  account: 'Main account',

  control: 'Control the screen', openScreen: 'Open the screen of the computer', on: 'On', battery: (n) => `battery ${n}%`, charging: (n) => `battery ${n}%, charging`,
  deskLocked: 'Desk is locked. Unlock it on the computer to see sessions and the screen.',
  screenOn: 'Screen on', lock: 'Lock', sleep: 'Sleep', filesTile: 'Files', clipboard: 'Clipboard',
  screenOnDone: 'The screen is turning on', lockDone: 'Computer locked', sleepAsk: 'Put the computer to sleep?', sleepText: 'Agents stop working until the computer wakes up.',
  always: 'Always available', alwaysNote: 'The screen may turn off, but the computer stays awake while it is plugged in.',
  noScreenRight: 'This phone has no access to the screen. Turn it on in Desk on the computer.',
  noScreenPermission: 'On the computer, allow Desk to record the screen and use accessibility.',
  noRight: 'This phone does not have this right. Turn it on in Desk on the computer, in Settings, Remote and phone.',

  sleeps: (name) => `${name} is asleep`, silent: (name) => `${name} does not answer`,
  seen: (when) => `Last seen: ${when}.`, silentText: 'The computer is asleep or has no internet.',
  wake: 'Wake up', waking: 'Waking the computer…', wakingText: 'This usually takes a few seconds.', lastSessions: 'Show the last sessions',
  wakeNote: 'Waking works in the same Wi-Fi network. Before you leave home, turn on “Always available”.',
  wakeFailed: 'The computer did not wake up. Check that the phone is in the same Wi-Fi network.', noAddress: 'The phone does not know the address of this computer yet. Connect to it once while it is on.',

  endControl: 'Stop controlling', controlling: 'You control the screen', fullScreen: 'Turn to full screen', leaveFull: 'Leave full screen',
  pad: 'Touchpad: move a finger to move the pointer', padText: 'Move a finger to move the pointer. Tap to click. Two fingers scroll.',
  leftButton: 'Left button', rightButton: 'Right button', typeThere: 'Type on the computer', typeLabel: 'Text to type on the computer',

  noFiles: 'This folder is empty.', cutFiles: 'Showing the first 500 items.', binary: 'This file cannot be shown on the phone.', cutFile: 'Showing the start of the file.', copy: 'Copy', copied: 'Copied',
  onComputer: 'On the computer', emptyClipboard: 'The clipboard of the computer is empty or holds a picture.', copyToPhone: 'Copy to the phone', sendClipboard: 'Send the phone clipboard', clipboardSent: 'The clipboard is on the computer', phoneClipboardEmpty: 'The phone clipboard is empty.',

  project: 'Project', agent: 'Agent', computer: 'Computer', branch: 'Branch', projectFolder: 'in the project folder', newCopy: 'new copy', newCopyNote: 'The agent works on its own branch', projectFolderNote: 'The agent works on the same files as you',
  choose: 'Choose', task: 'What should the agent do?', start: 'Start', starting: 'Starting…', loading: 'Loading…',

  notifications: 'Notifications', newCount: (n) => (n === 0 ? 'Nothing new' : `New: ${n}`), talk: 'Call the agent',
  connectedComputer: 'Connected computer', changeComputer: 'Connect another computer', settings: 'Settings', language: 'Language', phoneNotifications: 'Notifications from Desk',
  phoneNotificationsNote: 'Approval requests, calls and bot replies while the app is in the background.',
  disconnect: 'Disconnect the computer', disconnectAsk: 'Disconnect this computer?', disconnectText: 'To connect it again you scan a new code.', version: (v) => `Desk ${v}`,

  notPaired: 'This phone is no longer connected to the computer. Connect it again in “More”.', stale: 'The request has changed. Read it once more.',
  noDictation: 'Dictation does not work. Check the microphone permission in the phone settings.',
  oldDesk: 'This needs a newer Desk on the computer.', failed: (e) => `Failed: ${e}`, noConnection: 'No connection to the computer.',
};

export const words = (locale: string): Words => (locale === 'en' ? en : pl);
