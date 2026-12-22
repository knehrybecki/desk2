// The only texts this server can send. A computer names the kind and never brings its own words.
// The same words as in `remote_delivery.rs`; a test compares them.
const DAY = 86400;
export const NOTICES = {
  approval: {
    group: "desk-approval", lives: DAY,
    pl: "Agent czeka na zgodę. Otwórz Desk i sprawdź prośbę.",
    en: "An agent waits for approval. Open Desk and check the request.",
  },
  finished: {
    group: "desk-finished", lives: DAY,
    pl: "Agent zakończył pracę. Szczegóły są w Desku.",
    en: "An agent has finished. The details are in Desk.",
  },
  botReply: {
    group: "desk-bot-reply", lives: DAY,
    pl: "Nowa odpowiedź bota. Szczegóły są w Desku.",
    en: "A new reply from a bot. The details are in Desk.",
  },
  call: {
    group: "desk-call", lives: 60,
    pl: "Agent prosi o rozmowę. Otwórz Desk.",
    en: "An agent asks for a call. Open Desk.",
  },
  test: {
    group: "desk-test", lives: DAY,
    pl: "Próbne powiadomienie z Deska.",
    en: "A test notification from Desk.",
  },
};
