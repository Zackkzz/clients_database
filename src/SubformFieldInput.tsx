import { FormChoiceDropdown, SubformLookupDropdown } from "./SubformLookupDropdown";
import type { SubformField } from "./subform-schema";
import { displayValue } from "./model";
import { subformLabel, type SubformValue } from "./subforms";

export function FieldInput({
  field,
  value,
  options,
  disabled,
  loading = false,
  inlineLookup = false,
  onChange,
  onFile,
}: {
  field: SubformField;
  value: SubformValue | undefined;
  options: { id: string; label: string }[];
  disabled: boolean;
  loading?: boolean;
  inlineLookup?: boolean;
  onChange: (value: SubformValue) => void;
  onFile: (file: File | undefined) => void;
}) {
  const label = subformLabel(field);
  const multi = field.type === 14 || field.type === 15;
  if (field.type === 19)
    return (
      <>
        <input
          type="file"
          aria-label={label}
          disabled={disabled}
          onChange={(event) => onFile(event.target.files?.[0])}
        />
        {value && <small>Current file: {displayValue(value)}</small>}
      </>
    );
  if (field.type === 16)
    return (
      <FormChoiceDropdown
        label={label}
        options={[{ id: "false", label: "No" }, { id: "true", label: "Yes" }]}
        value={String(value ?? false)}
        disabled={disabled}
        onChange={(next) => onChange(next === "true")}
      />
    );
  if (field.is_lookup_field || multi) {
    const choices = field.is_lookup_field
      ? options
      : (field.choices ?? []).map((choice) => ({
          id: choice.value,
          label: choice.value,
        }));
    const selected = Array.isArray(value)
      ? value
      : value
        ? [String(value)]
        : [];
    const all = [
      ...choices,
      ...selected
        .filter((id) => !choices.some((option) => option.id === id))
        .map((id) => ({ id, label: `Current selection (${id})` })),
    ];
    if (inlineLookup && !multi)
      return (
        <FormChoiceDropdown
          label={label}
          options={all}
          value={selected[0] ?? ""}
          clearLabel={field.mandatory ? undefined : "clear selection"}
          disabled={disabled}
          loading={loading}
          onChange={onChange}
        />
      );
    return (
      <SubformLookupDropdown
        label={label}
        options={all}
        selected={selected}
        multiple={multi}
        disabled={disabled}
        loading={loading}
        onChange={onChange}
      />
    );
  }
  if (field.choices?.length || field.type === 12 || field.type === 13)
    return (
      <FormChoiceDropdown
        label={label}
        options={(field.choices ?? []).map(({ value }) => ({ id: value, label: value }))}
        clearLabel="clear selection"
        disabled={disabled}
        loading={loading}
        value={String(value ?? "")}
        onChange={onChange}
      />
    );
  if (field.type === 2)
    return (
      <textarea
        aria-label={label}
        disabled={disabled}
        maxLength={field.max_char}
        rows={3}
        value={String(value ?? "")}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  return (
    <input
      aria-label={label}
      disabled={disabled}
      maxLength={field.max_char}
      type={
        field.type === 3
          ? "email"
          : field.type === 27
            ? "tel"
            : field.type === 10
              ? "date"
              : field.type === 11
                ? "datetime-local"
                : [5, 6, 7, 8].includes(field.type)
                  ? "number"
                  : "text"
      }
      step={field.type === 5 ? 1 : "any"}
      value={String(value ?? "")}
      onInput={(event) => onChange(event.currentTarget.value)}
      onBlur={(event) => {
        if (
          ["C4_Number", "Project_Name", "Project_ID"].includes(field.link_name)
        )
          onChange(event.currentTarget.value.trim());
      }}
    />
  );
}
