import { filterLookupOptions, indexLookupOptions } from "./lookup-options";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FloatingDropdown, revealDropdownOption } from "./FloatingDropdown";
import { Icon } from "./Icon";
import { DropdownIndicator, DropdownOptionMark } from "./DropdownIndicator";

/** Searchable lookup with a top-layer menu, so dialog scrolling cannot clip choices. */
export function SubformLookupDropdown({
  inputId,
  label,
  options,
  selected,
  multiple,
  disabled,
  clearable = false,
  loading = false,
  inlineSelection = false,
  placeholder = "Find an option…",
  onChange,
}: {
  inputId?: string;
  label: string;
  options: { id: string; label: string }[];
  selected: string[];
  multiple: boolean;
  disabled: boolean;
  clearable?: boolean;
  loading?: boolean;
  inlineSelection?: boolean;
  placeholder?: string;
  onChange: (value: string | string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapper = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const optionIndex = useMemo(
    () => indexLookupOptions(options, true),
    [options],
  );
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const blocked = disabled || loading;
  const expanded = open && !blocked;
  const matches = useMemo(
    () => (expanded ? filterLookupOptions(optionIndex, query) : []),
    [expanded, optionIndex, query],
  );
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);
  useLayoutEffect(() => {
    if (expanded) revealDropdownOption(`${id}-${activeIndex}`);
  }, [activeIndex, expanded, id, query]);
  function choose(value: string) {
    if (blocked) return;
    onChange(
      multiple
        ? selectedIds.has(value)
          ? selected.filter((item) => item !== value)
          : [...selected, value]
        : value,
    );
    setQuery("");
    setActive(0);
    if (!multiple) setOpen(false);
  }
  return (
    <div
      ref={wrapper}
      className="subform-lookup-dropdown"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setOpen(false);
      }}
    >
      <div
        className="subform-lookup-control dropdown-input"
        onClick={() => {
          if (blocked) return;
          input.current?.focus({ preventScroll: true });
          setOpen(!expanded);
          setActive(0);
          if (expanded) setQuery("");
        }}
      >
        {!inlineSelection && selected.map((value) => {
          const optionLabel = optionIndex.byId.get(value)?.label;
          return (
            <span className="subform-lookup-chip" key={value}>
              <span>{optionLabel ?? `Current selection (${value})`}</span>
              <button
                type="button"
                aria-label={`Remove ${label}: ${optionLabel ?? value}`}
                disabled={blocked}
                onClick={(event) => {
                  event.stopPropagation();
                  input.current?.focus({ preventScroll: true });
                  onChange(multiple ? selected.filter((item) => item !== value) : "");
                }}
              >
                <Icon name="close" size={14} />
              </button>
            </span>
          );
        })}
        <input
          id={inputId}
          ref={input}
          role="combobox"
          aria-label={`Find ${label}`}
          aria-busy={loading || undefined}
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-activedescendant={
            expanded && matches[activeIndex]
              ? `${id}-${activeIndex}`
              : undefined
          }
          placeholder={loading ? "loading..." : !inlineSelection && selected.length ? undefined : placeholder}
          value={loading ? "" : inlineSelection && !expanded && selected[0]
            ? (optionIndex.byId.get(selected[0])?.label ?? selected[0])
            : query}
          disabled={blocked}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && expanded) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              const count = expanded
                ? matches.length
                : filterLookupOptions(optionIndex, query).length;
              event.preventDefault();
              setOpen(true);
              setActive(() =>
                !expanded
                  ? event.key === "ArrowUp"
                    ? Math.max(0, count - 1)
                    : 0
                  : Math.max(
                      0,
                      Math.min(
                        matches.length - 1,
                        activeIndex + (event.key === "ArrowDown" ? 1 : -1),
                      ),
                    ),
              );
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (expanded && matches[activeIndex])
                choose(matches[activeIndex].id);
              else setOpen(true);
            }
          }}
        />
        {inlineSelection &&
        !multiple &&
        clearable &&
        selected.length > 0 &&
        !loading ? (
          <button
            type="button"
            className="dropdown-clear-button"
            aria-label={`Clear ${label}`}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              input.current?.focus({ preventScroll: true });
              onChange("");
              setQuery("");
              setActive(0);
              setOpen(false);
            }}
          >
            <Icon name="close" size={14} />
          </button>
        ) : (
          <DropdownIndicator loading={loading} expanded={expanded} />
        )}
      </div>
      {expanded && (
        <FloatingDropdown
          className="client-choice-menu subform-lookup-menu"
          role="listbox"
          id={id}
          aria-label={`${label} options`}
          aria-multiselectable={multiple}
        >
          {matches.map((option, index) => (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              key={option.id}
              id={`${id}-${index}`}
              className={activeIndex === index ? "active" : ""}
              aria-selected={selectedIds.has(option.id)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option.id)}
            >
              {multiple && option.id !== "" && (
                <DropdownOptionMark selected={selectedIds.has(option.id)} />
              )}
              {option.label}
            </button>
          ))}
          {!matches.length && <p role="status">No matching options</p>}
        </FloatingDropdown>
      )}
    </div>
  );
}

/** Show a fixed set of single-choice values with the same searchable menu. */
export function FormChoiceDropdown({
  inputId,
  label,
  options,
  value,
  onChange,
  clearable,
  disabled = false,
  loading = false,
}: {
  inputId?: string;
  label: string;
  options: { id: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  clearable?: boolean;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <SubformLookupDropdown
      inputId={inputId}
      label={label}
      options={options}
      selected={value ? [value] : []}
      multiple={false}
      inlineSelection
      disabled={disabled}
      clearable={clearable}
      loading={loading}
      onChange={(next) => {
        if (typeof next === "string" && next !== value) onChange(next);
      }}
    />
  );
}
