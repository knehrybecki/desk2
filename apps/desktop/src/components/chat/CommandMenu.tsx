import { useEffect } from "react";
import { useTr } from "@/dc/useTr";
import { typedAlias, type CommandRow } from "@/lib/slashCommands";
import "./parts.css";

const FROM = { desk: "Desk", skill: "Skill" };

/** Id of a line of the list, for `aria-activedescendant` of the message field. */
export const commandId = (menu: string, name: string) => `${menu}-${name}`;

/** The "/" list over the message field. The field keeps the focus, and with it the keys (chat.logic.ts). */
export function CommandMenu({ id, rows, at, typed, note, room, onOver, onPick }: {
  id: string;
  rows: CommandRow[];
  /** The chosen line. */
  at: number;
  /** What is typed after "/". */
  typed: string;
  note: string;
  /** Free height over the message field. */
  room: number;
  onOver: (row: CommandRow) => void;
  onPick: (row: CommandRow) => void;
}) {
  const tr = useTr();
  const chosen = rows[at]?.name;
  useEffect(() => {
    if (chosen) document.getElementById(commandId(id, chosen))?.scrollIntoView({ block: "nearest" });
  }, [id, chosen, typed]);
  return (
    <div className="cx-cmds" data-popup="true" style={{ maxHeight: room }}>
      <div className="cx-cmds-head">
        <span>{tr("Polecenia")}</span>
        {rows.length > 0 && (
          <span className="cx-cmds-keys" aria-hidden="true">
            <span className="kbd">↑↓</span> {tr("wybór")} <span className="kbd">Tab</span> {tr("wstaw")}
          </span>
        )}
      </div>
      {rows.length > 0 && (
        <div className="cx-cmds-list" role="listbox" id={id} aria-label={tr("Polecenia")}>
          {rows.map((row, i) => {
            const alias = typedAlias(row, typed);
            return (
              <button
                key={row.name}
                type="button"
                role="option"
                id={commandId(id, row.name)}
                className="cx-cmd"
                tabIndex={-1}
                aria-selected={i === at}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== at && onOver(row)}
                onClick={() => onPick(row)}
              >
                <span className="cx-cmd-name">
                  /{row.name}{alias && ` (${alias})`} {row.hint && <i>{row.hint}</i>}
                  {row.from && <span className="cx-tag">{FROM[row.from]}</span>}
                </span>
                {row.text && <span className="cx-cmd-text">{row.text}</span>}
              </button>
            );
          })}
        </div>
      )}
      {note && <div className="cx-cmds-note" role="status">{note}</div>}
    </div>
  );
}
