# Wpis w sklepie (szkic)

Limity Google: nazwa 30 znaków, krótki opis 80, pełny opis 4000.
Tekst opisuje tylko to, co ma aplikacja na telefon w wersji 2.0.10.

- **Kategoria:** Produktywność (Productivity). Druga możliwość: Narzędzia (Tools).
- **Typ:** aplikacja, bezpłatna. Uwaga: aplikacji wydanej jako bezpłatna nie da się później zmienić na płatną.
- **Strona:** strona do pobierania Deska.
- **E-mail kontaktowy:** [DO UZUPEŁNIENIA]. Będzie widoczny publicznie w sklepie.

## Polski (pl-PL)

### Nazwa

```text
Desk: agenci AI w telefonie
```

### Krótki opis

```text
Rozmawiaj z agentami AI na swoim komputerze i steruj nim z telefonu.
```

### Pełny opis

```text
Desk na telefon łączy się z programem Desk na Twoim komputerze. Rozmawiasz z agentami AI, odpowiadasz na ich pytania i sterujesz komputerem, gdy nie ma Cię przy biurku.

WAŻNE: potrzebujesz programu Desk na komputerze z systemem macOS, Windows lub Linux. Bez sparowanego komputera aplikacja pokazuje tylko ekran łączenia. Agenci pracują na komputerze i korzystają z kont, które tam masz. Ta aplikacja nie zawiera własnego modelu AI ani dostępu do płatnych usług AI.

ROZMOWY Z AGENTAMI
• Czytaj trwające sesje i pisz w nich dalej.
• Zacznij nową sesję w wybranym projekcie albo rozmowę bez projektu.
• Dodaj zdjęcie lub plik do 40 MB.
• Zobacz, co agent zmienił w plikach, i zajrzyj do terminala.

ZGODY I PYTANIA
• Przeczytaj, o co prosi agent, i zezwól albo odrzuć.
• Oceń makiety ekranów, zanim agent zacznie budować.
• Dostaniesz powiadomienie, gdy agent skończy albo czeka na Ciebie.

BOTY I LIMITY
• Pisz do swoich botów, uruchamiaj je i zmieniaj ich ustawienia.
• Sprawdź zużycie limitów na swoich kontach AI.

STEROWANIE KOMPUTEREM
• Zobacz ekran komputera i używaj myszy oraz klawiatury.
• Przeglądaj pliki projektów i przenoś tekst przez schowek.
• Zablokuj, uśpij albo obudź komputer. Budzenie działa w tej samej sieci Wi-Fi.
Zakres tych funkcji zależy od systemu komputera i od zgód, które tam dasz.

GŁOS
• Dyktuj wiadomości i rozmawiaj z agentem na żywo. Rozpoznawanie mowy działa po polsku.

POŁĄCZENIE I DOSTĘP
• Łączysz telefon jednorazowym kodem QR z komputera.
• Połączenie telefonu z komputerem jest szyfrowane na całej drodze.
• Sam wybierasz, co telefon może: sesje, zgody, ekran, zasilanie, pliki, odblokowanie. Dostęp cofniesz na komputerze w każdej chwili.
• Aplikacja nie wymaga zakładania konta i nie ma reklam.

Powiadomienia przychodzą bezpośrednio z Twojego komputera. Dlatego po sparowaniu Desk utrzymuje połączenie w tle i pokazuje o tym stałe powiadomienie.

Aplikacja działa po polsku i angielsku.
```

## English (en-US)

### Title

```text
Desk: AI agents on your phone
```

### Short description

```text
Talk to the AI agents on your computer and control it from your phone.
```

### Full description

```text
Desk for your phone connects to the Desk program on your computer. Talk to your AI agents, answer their questions and control the computer when you are away from your desk.

IMPORTANT: you need the Desk program on a computer with macOS, Windows or Linux. Without a paired computer the app shows only the connection screen. The agents work on the computer and use the accounts you have there. This app has no AI model of its own and gives no access to paid AI services.

TALK TO YOUR AGENTS
• Read running sessions and keep writing in them.
• Start a new session in a project, or a chat without one.
• Add a photo or a file of up to 40 MB.
• See what the agent changed in your files, and look at the terminal.

APPROVALS AND QUESTIONS
• Read what an agent asks for, then allow or reject it.
• Review screen mockups before the agent starts to build.
• Get a notification when an agent has finished or waits for you.

BOTS AND LIMITS
• Write to your bots, run them and change their settings.
• Check how much of your AI account limits you have used.

CONTROL THE COMPUTER
• See the screen of the computer and use its mouse and keyboard.
• Browse project files and move text through the clipboard.
• Lock the computer, put it to sleep or wake it. Waking works on the same Wi-Fi network.
What is available depends on the system of the computer and on the permissions you give there.

VOICE
• Dictate messages and talk to an agent live. Speech recognition currently works in Polish only.

CONNECTION AND ACCESS
• Pair the phone with a one-time QR code from the computer.
• The connection between the phone and the computer is end-to-end encrypted.
• You choose what the phone may do: sessions, approvals, screen, power, files, unlocking. You can take the access away on the computer at any time.
• The app needs no account and has no ads.

Notifications come directly from your computer. That is why, once paired, Desk keeps a connection in the background and shows a permanent notification about it.

The app works in Polish and English.
```

## Dlaczego tak

- Nazw agentów i firm AI nie ma we wpisie. Cudze marki w opisie zwiększają ryzyko odrzucenia.
- Nie ma słów „najlepszy”, „nowość” ani „za darmo”. Google odradza je w materiałach sklepu.
- Angielski tekst mówi wprost, że mowa działa tylko po polsku. W kodzie język jest ustawiony na stałe (`apps/mobile/src/callVoice.ts:5`).
