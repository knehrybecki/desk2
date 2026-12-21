import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { VerificationReview } from "./PersistentBar";

test("shows the changed check and its diff before the owner can confirm", () => {
  const html = renderToStaticMarkup(
    <VerificationReview
      review={{ id: "review", diff: "-old check\n+new check", baselineMissing: false }}
      busy={false}
      tr={makeTr("en")}
      onConfirm={() => {}}
    />,
  );
  expect(html).toContain("Verified, but the check itself changed.");
  expect(html).toMatch(/<pre[^>]*>-old check\n\+new check<\/pre>.*<button[^>]*>Accept result and finish<\/button>/s);
});
