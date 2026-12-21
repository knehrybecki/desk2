import { describe, expect, it } from 'vitest';
import { normalize, parseCommand, type Action } from './commands';

describe('polecenia głosowe', () => {
  const commands: [string, Action][] = [
    ['Otwórz notatki.', { type: 'app', name: 'notatki' }],
    ['otwórz Safari', { type: 'app', name: 'Safari' }],
    ['uruchom Visual Studio Code', { type: 'app', name: 'Visual Studio Code' }],
    ['otwórz Claude', { type: 'open', app: 'claude' }],
    ['pisz', { type: 'write', enabled: true }],
    ['koniec pisania', { type: 'write', enabled: false }],
    ['zamknij', { type: 'close' }],
    ['zamknij okno', { type: 'close' }],
    ['zamknij wszystko', { type: 'close-all' }],
    ['zminimalizuj', { type: 'window', op: 'minimize' }],
    ['pełny ekran', { type: 'window', op: 'fullscreen' }],
    ['na lewo', { type: 'move', direction: 'lewo' }],
    ['przesuń okno w prawo', { type: 'move', direction: 'prawo' }],
    ['przesuń na środek', { type: 'move', direction: 'srodek' }],
    ['powiększ', { type: 'scale', factor: 1.25 }],
    ['pomniejsz okno', { type: 'scale', factor: 0.8 }],
    ['przewiń w dół', { type: 'scroll', dir: 'down' }],
    ['Przewiń w górę.', { type: 'scroll', dir: 'up' }],
    ['kliknij', { type: 'click' }],
    ['kliknij dwa razy', { type: 'double' }],
    ['prawy klik', { type: 'right-click' }],
    ['cofnij', { type: 'undo' }],
    ['wpisz: Kupić żółtą farbę.', { type: 'type', text: 'Kupić żółtą farbę' }],
    ['kalibracja', { type: 'calibrate' }],
    ['naucz dłoń', { type: 'tune' }],
    ['przegląd', { type: 'overview' }],
    ['wróć', { type: 'back' }],
    ['tak', { type: 'yes' }],
    ['nie', { type: 'no' }],
    ['wyślij', { type: 'send-draft' }],
    ['wyczyść', { type: 'clear' }],
    ['desk', { type: 'wake' }],
    ['hej desk!', { type: 'wake' }],
    ['Śpij.', { type: 'sleep' }],
    ['pa pa', { type: 'sleep' }],
    ['pokaż kamerę', { type: 'preview', enabled: true }],
    ['ciii', { type: 'mic', enabled: false }],
    ['słuchaj', { type: 'mic', enabled: true }],
  ];

  it.each(commands)('rozpoznaje „%s”', (text, action) => {
    expect(parseCommand(text)).toEqual(action);
  });

  it.each(['Claude', 'klod', 'klaud', 'kloud', 'cloud'])('odróżnia „%s, zrób” od otwierania karty', (name) => {
    expect(parseCommand(`  ${name}, zrób listę Łódź–Warszawa!`)).toEqual({ type: 'send', text: 'zrób listę Łódź–Warszawa!' });
    expect(parseCommand(name)).toEqual({ type: 'open', app: 'claude' });
    expect(parseCommand('otwórz ' + name)).toEqual({ type: 'open', app: 'claude' });
  });

  it('do agenta tylko zdania z „desk, …”, a przy otwartym Claude do szkicu', () => {
    expect(parseCommand('napisz nowego maila do Ani')).toEqual({ type: 'unknown' });
    expect(parseCommand('Desk, napisz nowego maila do Ani.')).toEqual({ type: 'agent', text: 'napisz nowego maila do Ani.' });
    expect(parseCommand('hej desk napisz maila')).toEqual({ type: 'agent', text: 'napisz maila' });
    expect(parseCommand('desk, przewiń w dół')).toEqual({ type: 'scroll', dir: 'down' });
    expect(parseCommand('deskowanie szalunku')).toEqual({ type: 'unknown' });
    expect(parseCommand('Zamknij fakturę.', true)).toEqual({ type: 'draft', text: 'Zamknij fakturę.' });
    expect(parseCommand('hmm')).toEqual({ type: 'unknown' });
    expect(parseCommand('...', true)).toEqual({ type: 'unknown' });
  });

  it('rozpoznaje polskie litery, ich postać rozłożoną i zapis bez znaków', () => {
    expect(normalize('ĄĆĘŁŃÓŚŹŻ')).toBe('acelnoszz');
    expect(parseCommand('PRZEWIŃ W GÓRĘ'.normalize('NFD'))).toEqual({ type: 'scroll', dir: 'up' });
    expect(parseCommand('otworz kalkulator')).toEqual({ type: 'app', name: 'kalkulator' });
    expect(parseCommand('pelny ekran')).toEqual({ type: 'window', op: 'fullscreen' });
    expect(parseCommand('naucz dlon')).toEqual({ type: 'tune' });
  });

  it('rozpoznaje polecenia transkrypcji z „desk” i „hej desk”', () => {
    expect(parseCommand('desk, transkrypcja')).toEqual({ type: 'transcription', op: 'start' });
    expect(parseCommand('hej desk, transkrypcja')).toEqual({ type: 'transcription', op: 'start' });
    expect(parseCommand('Hej desk zacznij transkrypcję')).toEqual({ type: 'transcription', op: 'start' });
    expect(parseCommand('desk, koniec transkrypcji')).toEqual({ type: 'transcription', op: 'stop' });
    expect(parseCommand('hej desk, zakończ transkrypcję!')).toEqual({ type: 'transcription', op: 'stop' });
    expect(parseCommand('desk, pauza transkrypcji')).toEqual({ type: 'transcription', op: 'pause' });
    expect(parseCommand('desk, wznów transkrypcję')).toEqual({ type: 'transcription', op: 'resume' });
  });
});
