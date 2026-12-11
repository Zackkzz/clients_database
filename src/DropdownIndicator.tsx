import { Icon } from "./Icon";

export function DropdownIndicator({
  loading,
  expanded,
}: { loading: boolean; expanded: boolean }) {
  return (
    <span className="dropdown-indicator" aria-hidden="true">
      {loading ? (
        <span className="dropdown-spinner" />
      ) : (
        <span className={expanded ? "dropdown-chevron-expanded" : undefined}>
          <Icon name="chevron-down" />
        </span>
      )}
    </span>
  );
}

export function DropdownOptionMark({ selected = false }: { selected?: boolean }) {
  return (
    <span className="dropdown-option-check" aria-hidden="true">
      {selected && <Icon name="check" size={14} />}
    </span>
  );
}
