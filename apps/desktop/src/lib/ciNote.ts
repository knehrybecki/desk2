/** How the failed tests of GitHub begin when Desk gives them back to the agent (`header` in ci_return/message.rs). */
const HEADERS = ["[Desk: automatyczna wiadomość o testach na GitHubie, nie od właściciela]", "[Desk: an automatic message about the tests on GitHub, not from the owner]"];
export const isCiNote = (text: string) => HEADERS.some((h) => text.startsWith(h));
