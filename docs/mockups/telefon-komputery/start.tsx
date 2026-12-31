// The app of the mockup, or the locked screen of the phone with the notifications, which open the app.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Appearance } from 'react-native-web';
import App from '@mobile/App';
import { C } from '@mobile/src/desk/colors';
import { emit, state } from './computers';
import { EN, fleet } from './fleet';
import { goBack, onKeyboard, setKeyboard } from '../telefon-2/stubs/react-native';

const S = (window as any).__scene;
Object.assign(state, { swarm: 'work' }, S.state ?? {});
(Appearance as any).setColorScheme = () => {};
const say = (pl: string, en: string) => (EN() ? en : pl);

/** Drawn roughly like the phone draws it: only the words and what a tap does are ours. */
function Locked({ onOpen }: { onOpen: (sheet: string, at?: string) => void }) {
  const ios = S.os === 'ios', big = S.letters, light = S.kept['desk2.theme'] === 'light';
  const ink = light ? '#15171c' : '#f3f3f6', card = light ? 'rgba(255,255,255,.86)' : 'rgba(40,42,50,.92)', soft = light ? '#4a4d57' : '#c3c5ce';
  const many = fleet.many();
  const notes = [
    ...(many ? [{ id: 'pc', from: fleet.get('pc').name, text: say('Agent czeka na zgodę. Otwórz Desk i sprawdź prośbę.', 'An agent waits for approval. Open Desk and check the request.'), when: say('teraz', 'now'), run: () => onOpen('ask:pc') }] : []),
    { id: 'demo', from: many ? fleet.get('demo').name : 'Desk', text: say('Agent zakończył pracę. Szczegóły są w Desku.', 'An agent has finished. The details are in Desk.'), when: say('4 min', '4 min'), run: () => onOpen('') },
  ];
  const mark = <span style={{ flex: 'none', width: ios ? 38 : 24, height: ios ? 38 : 24, borderRadius: ios ? 9 : 12, background: '#121215', color: '#f2f2f5', display: 'grid', placeItems: 'center', font: `700 ${ios ? 18 : 12}px Inter` }}>D</span>;
  return (
    <div style={{ height: '100%', boxSizing: 'border-box', padding: `${S.insets.top + (ios ? 36 : 28)}px 12px ${S.insets.bottom + 12}px`, background: light ? '#cfd6e2' : '#1b2130', color: ink, fontFamily: ios ? '-apple-system,system-ui' : 'Roboto,system-ui', overflowY: 'auto' }}>
      <div style={{ textAlign: ios ? 'center' : 'left', padding: '0 12px 28px' }}>
        <div style={{ fontSize: 17 }}>{say('poniedziałek, 28 grudnia', 'Monday, 28 December')}</div>
        <div style={{ fontSize: 76, lineHeight: '84px', fontWeight: ios ? 600 : 400 }}>10:44</div>
      </div>
      <div style={{ display: 'grid', gap: 8 }}>
        {notes.map((n) => (
          <button key={n.id} data-press="1" onClick={n.run} style={{ display: 'flex', gap: 12, alignItems: ios ? 'center' : 'flex-start', width: '100%', textAlign: 'left', border: 0, borderRadius: ios ? 22 : 24, padding: 14, background: card, color: ink, font: 'inherit', cursor: 'pointer' }}>
            {mark}
            <span style={{ flex: 1, minWidth: 0, fontSize: 15 * big, lineHeight: 1.35 }}>
              {ios ? null : <span style={{ display: 'block', fontSize: 12 * big, color: soft }}>Desk · {n.when}</span>}
              <span style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}><b style={{ fontWeight: 600 }}>{n.from}</b>{ios ? <span style={{ fontSize: 13 * big, color: soft }}>{n.when}</span> : null}</span>
              <span style={{ display: 'block' }}>{n.text}</span>
            </span>
          </button>
        ))}
        {ios ? null : <div style={{ display: 'flex', gap: 12, alignItems: 'center', borderRadius: 24, padding: 14, background: card, color: soft, fontSize: 13 * big }}>{mark}<span>{many ? say('Połączono z 2 komputerami, powiadomienia działają', 'Connected to 2 computers, notifications work') : say('Połączono z komputerem, powiadomienia działają', 'Connected to the computer, notifications work')}</span></div>}
      </div>
    </div>
  );
}
function Root() {
  const [locked, setLocked] = useState(!!S.state?.locked);
  return locked ? <Locked onOpen={(sheet) => { setLocked(false); setTimeout(() => fleet.show(sheet), 600); }} /> : <App />;
}
createRoot(document.getElementById('root')!).render(<Root />);

const keys = document.createElement('div');
keys.id = 'keys'; keys.setAttribute('aria-hidden', 'true');
const row = (all: string, side = 0) => `<div style="padding:0 ${side}px">${[...all].map((k) => `<i>${k}</i>`).join('')}</div>`;
keys.innerHTML = `${row('qwertyuiop')}${row('asdfghjkl', 18)}<div><i class="w">⇧</i>${[...'zxcvbnm'].map((k) => `<i>${k}</i>`).join('')}<i class="w">⌫</i></div><div><i class="w">123</i><i class="s">${say('polski', 'English')}</i><i class="w">↵</i></div>`;
keys.addEventListener('mousedown', (e) => e.preventDefault());
document.body.append(keys);
onKeyboard((h) => { keys.style.cssText = `display:${h ? 'flex' : 'none'};height:${h}px`; keys.dataset.look = C.p0 === '#F7F7F8' ? 'light' : 'dark'; });
// The phone puts its keyboard away with the field; here nobody tells.
new MutationObserver(() => { if (!document.querySelector('input, textarea')) setKeyboard(0); }).observe(document.body, { childList: true, subtree: true });
Object.assign(window, { __phone: { emit, goBack, setKeyboard, colors: () => ({ ...C }) } });
