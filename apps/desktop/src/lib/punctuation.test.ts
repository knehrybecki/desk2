import { describe, expect, it } from "vitest";
import { missingComma, missingEnd } from "./punctuation";
import { FRESH, HARD, TUNED } from "./punctuation.corpus";

/** Types the text word by word, as `autocorrect.ts` does, and sends it. */
function write(text: string, send = false): string {
  let out = "";
  for (const part of text.match(/\S+\s*|\s+/g) ?? []) {
    out += part;
    const end = out.trimEnd().length;
    const comma = end < out.length && missingComma(out, end);
    if (comma) out = `${out.slice(0, comma.at)},${out.slice(comma.at)}`;
  }
  const end = send && missingEnd(out);
  return end ? out.slice(0, end.at) + end.mark + out.slice(end.at) : out;
}
const typed = (text: string) => write(`${text} `).trimEnd();
const sent = (text: string) => write(text, true);
const same = (...texts: string[]) => { for (const text of texts) expect(typed(text)).toBe(text); };
/** Without its commas each text comes back whole. */
const back = (...texts: string[]) => { for (const text of texts) expect(typed(text.replaceAll(",", ""))).toBe(text); };

describe("commas", () => {
  it("że", () => {
    back("myślę, że działa", "Dobrze, że jesteś", "chodzi o to, że wolno", "To, że działa");
    same("i że tak", "powiedział i że wróci", "tak że nie", "z tym że wolniej", "Że co");
  });
  it("mimo że, chyba że, tylko że, zwłaszcza że: in front of both words; dlatego że: none", () => {
    back("zostaw to, mimo że dziwne", "zrobię jutro, chyba że wolisz dziś", "działa, tylko że wolno", "poczekaj, zwłaszcza że pada");
    same("Mimo że działa", "nie tylko że wolno", "wiem tylko że wolno", "robię to dlatego że muszę", "ale mimo że działa");
  });
  it("ze without the Polish letter only where the preposition cannot stand", () => {
    expect(typed("mysle ze to dziala")).toBe("mysle, ze to dziala");
    same("wracam ze sklepu", "idę ze mną", "plik ze zdjęciem", "poczekaj ze trzy dni");
  });
  it("żeby, aby", () => {
    back("zrób to tak, żeby działało", "dodaj filtr, abym widział");
    expect(typed("dodaj filtr zebym widzial")).toBe("dodaj filtr, zebym widzial");
    same("tylko żeby działało", "i żeby było ładnie", "Żeby działało", "bolą mnie zęby bardzo");
  });
  it("gdy, jeśli, skoro, zanim, ponieważ", () => {
    back("znika, gdy klikam", "powiedz, jeśli wolisz inaczej", "usuń, ponieważ nikt nie używa", "sprawdź, zanim wyślesz", "zostaw, skoro działa");
    same("nawet jeśli działa", "tylko gdy trzeba", "Gdy klikam", "a gdy klikam", "w chwili gdy klikam", "tuż zanim wyślesz", "no to jeśli chcesz");
  });
  it("bo, ale, lecz, czyli", () => {
    back("popraw, bo nie działa", "działa, ale wolno", "nie dziś, lecz jutro", "w piątek, czyli jutro", "Tak, ale później");
    same("no ale działa", "Ale działa", "tylko bo tak", "wcale ale to wcale");
  });
  it("więc between clauses, not inside one", () => {
    back("nie działa, więc popraw");
    same("a więc działa", "Zrób więc kopię", "to jest więc dobre", "tak więc działa");
  });
  it("a with a word that opposes or follows", () => {
    back("zrób makietę, a potem kod", "dziś, a nie jutro");
    same("między teraz a potem", "wariant a nie działa", "biały a czarny", "wersja A nie działa");
  });
  it("który, also after a preposition", () => {
    back("plik, który wysłałem", "ekran, w którym wybieram", "sesja, z którą rozmawiam");
    expect(typed("plik ktory wyslalem")).toBe("plik, ktory wyslalem");
    same("W którym pliku", "Który plik", "i w którym jest błąd", "jeden z których działa", "umowa na podstawie której działamy", "dokument w trakcie którego spał", "nie to które chciałem");
  });
  it("questions that hang on a verb", () => {
    back("sprawdź, czy działa", "nie wiem, jak to zrobić", "powiedz mi, co zostało", "zastanawiam się, czy warto", "daj znać, kiedy skończysz", "nie wiem, o co chodzi", "sprawdź, w jakim pliku");
    same("sprawdź jak najszybciej", "sprawdzaj co godzinę", "sprawdź co 5 minut", "sprawdź co trzeci wiersz", "napisz jak człowiek", "kawa czy herbata", "Wiesz co zrób to", "zrób jak wczoraj", "nie wiem co");
  });
  it("pairs: tam, gdzie; wszystko, co; to, co", () => {
    back("tylko tam, gdzie trzeba", "wszystko, co mamy", "zrób to, co wczoraj", "wróć do tego, co wczoraj");
    same("To co robimy", "no to co teraz");
  });
  it("English: only but with a new subject", () => {
    back("it works, but it is slow", "I tried, but I can't");
    same("slow but steady", "nothing but it works", "But it works", "I think that it works because we fixed it");
  });
  it("never doubles a comma or another mark, and leaves lists of things", () => {
    same("myślę, że działa", "myślę , że działa", "uwaga: że działa", "wiem – że działa", "chleb, mleko i masło", "czerwony, zielony lub niebieski", "Działa. Ale wolno");
  });
  it("leaves code, paths, addresses, commands, lists and quotations", () => {
    same(
      "`myślę że działa", "```\nmyślę że działa", "- myślę że działa", "1. myślę że działa", "/model myślę że działa", "/plan zrób to\nmyślę że działa", "> myślę że działa", "# plik który działa",
      "git commit -m poprawki ale nie wszystkie", "src/plik.ts że", "https://a.pl że", "@plik.ts który", "nazwaPliku który", "`plik` który", "myślę  że działa", "    myślę że działa",
    );
  });
});

describe("end of a sentence", () => {
  const ends = (mark: string, ...texts: string[]) => { for (const text of texts) expect(missingEnd(text)?.mark ?? "", text).toBe(mark); };
  it("puts a full stop after a finished sentence", () => {
    ends(".", "popraw ten przycisk na dole", "to jest gotowe", "jak skończysz, daj znać", "Działa. Teraz popraw kolor w menu", "fix the button in the menu", "do it now please");
    expect(missingEnd("to jest gotowe  \n")).toEqual({ at: 14, mark: "." });
    ends(".", "to jest gotowe (na telefonie)");
  });
  it("puts a question mark only when it is sure", () => {
    ends("?", "czy to działa", "dlaczego nie działa", "czemu tak długo", "jak to zrobić", "jak długo to trwa", "kiedy będzie gotowe", "gdzie jest plik", "co to znaczy", "czy myślisz, że zdążymy", "czy mam użyć tego czy tamtego", "why is it slow", "can you fix the menu", "how does it work");
    ends("", "czy działa czy nie to zostaw", "jak działa to super", "możesz to sprawdzić", "zrobiłeś to już", "jest już gotowe", "ok a czemu tak wolno", "a co z testami", "to kiedy skończysz", "działa to już tak", "nie działa eksport czemu", "jak będzie czas to zrobię", "what you did is good");
  });
  it("leaves short answers, unfinished texts and everything that is no prose", () => {
    ends("", "", "tak", "ok", "dalej", "ok super", "zrób to i", "idę do", "to jest gotowe.", "to jest gotowe!", "to jest gotowe…", "to jest gotowe:", "to jest gotowe 🙂", "to jest wersja 2", "to jest (gotowe", "/model opus na dziś", "/plan\nzrób to dobrze",
      "git push origin main", "npm run dev", "- to jest gotowe", "lista:\n2) to jest gotowe", "to jest w src/a.ts", "popraw to w @plik", "otwórz to https://a.pl", "to jest `kod`", "```\nto jest gotowe", "```\nkod\n```", "to jest nazwaPliku", "[Image #1]", "fix the bug in the");
  });
});

describe("messages written in a hurry", () => {
  /** Position by words: which word has a comma after it. */
  const commas = (text: string) => new Set(text.split(" ").flatMap((word, i) => (word.endsWith(",") ? [i] : [])));
  const measure = (rows: string[]) => {
    const sum = { messages: rows.length, commas: 0, right: 0, wrong: [] as string[], ends: 0, endsRight: 0, endsWrong: [] as string[], missed: [] as string[] };
    for (const row of rows) {
      const want = row.replace(/~$/, "");
      const got = sent(want.replaceAll(",", "").replace(/[.?]$/, ""));
      const [a, b] = [commas(want), commas(got)];
      sum.commas += a.size;
      for (const i of b) if (a.has(i)) sum.right++; else sum.wrong.push(got);
      if (b.size < a.size) sum.missed.push(got);
      const [end, mine] = [/[.?]$/.exec(want)?.[0], /[.?]$/.exec(got)?.[0]];
      if (end) sum.ends++;
      if (mine && mine === end) sum.endsRight++; else if (mine) sum.endsWrong.push(got);
    }
    return sum;
  };
  it("practically never puts a wrong mark", () => {
    const [tuned, fresh, hard] = [measure(TUNED), measure(FRESH), measure(HARD)];
    if (process.env.PUNCTUATION_REPORT) console.log(JSON.stringify({ tuned, fresh, hard }, null, 1));
    for (const sum of [tuned, fresh, hard]) expect([...sum.wrong, ...sum.endsWrong]).toEqual([]);
    expect(TUNED.length + FRESH.length + HARD.length).toBeGreaterThanOrEqual(40);
  });
});
