import { useMemo, useState } from "react";
import { Check, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  connectionTypes,
  type ConnectionTypeEntry,
} from "./connection-catalog";

export function ConnectionTypeIcon({
  entry,
}: {
  entry: Pick<ConnectionTypeEntry, "icon" | "tone">;
}) {
  const Icon = entry.icon;
  return (
    <span
      className={cn("ybox-connection-icon", `ybox-connection-icon--${entry.tone}`)}
      aria-hidden="true"
    >
      <Icon strokeWidth={1.8} />
    </span>
  );
}

export function ConnectionTypePicker({
  onSelect,
  selected,
}: {
  onSelect: (entry: ConnectionTypeEntry) => void;
  selected?: string;
}) {
  const [query, setQuery] = useState("");
  const entries = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term
      ? connectionTypes.filter((entry) =>
          `${entry.label} ${entry.id} ${entry.hint ?? ""}`.toLocaleLowerCase().includes(term),
        )
      : connectionTypes;
  }, [query]);
  const databases = entries.filter((entry) => entry.kind === "database");
  const servers = entries.filter((entry) => entry.kind === "server");

  const renderEntry = (entry: ConnectionTypeEntry) => (
    <button
      key={entry.id}
      type="button"
      title={entry.hint}
      aria-label={entry.label}
      aria-pressed={selected === entry.id}
      onClick={() => onSelect(entry)}
      className={cn(
        "ybox-connection-type",
        selected === entry.id && "is-selected",
      )}
    >
      <ConnectionTypeIcon entry={entry} />
      <span className="ybox-connection-type__copy">
        <span className="ybox-connection-type__label">{entry.label}</span>
        {entry.hint && <span className="ybox-connection-type__hint">{entry.hint}</span>}
      </span>
      {selected === entry.id && (
        <span className="ybox-connection-type__check" aria-hidden="true">
          <Check strokeWidth={3} />
        </span>
      )}
    </button>
  );

  return (
    <div className="ybox-connection-typepicker">
      <div className="ybox-connection-search-wrap">
        <Search className="ybox-connection-search-icon" aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="ybox-connection-search"
          placeholder="搜索连接类型"
          aria-label="搜索连接类型"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {databases.length > 0 && (
        <section aria-label="数据库">
          <h3 className="ybox-connection-section-title">数据库</h3>
          <div className="ybox-connection-grid">{databases.map(renderEntry)}</div>
        </section>
      )}
      {servers.length > 0 && (
        <section aria-label="服务器">
          <h3 className="ybox-connection-section-title">服务器</h3>
          <div className="ybox-connection-grid">{servers.map(renderEntry)}</div>
        </section>
      )}
      {entries.length === 0 && (
        <div className="ybox-connection-typepicker__empty">
          没有匹配“{query}”的连接类型
        </div>
      )}
    </div>
  );
}
