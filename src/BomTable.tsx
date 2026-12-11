import { displayValue } from "./model";
import { creatorDate } from "./subform-api";
import type { SubformField } from "./subform-schema";
import { subformLabel, subformRowLabel, type SubformRow } from "./subforms";

export function bomRowLabel(row: SubformRow, fields: SubformField[]) {
  return (
    displayValue(row.values.Original_SN) || subformRowLabel("BOM", row, fields)
  );
}

export function BomTable({
  label,
  fields,
  rows,
  selection,
}: {
  label: string;
  fields: SubformField[];
  rows: SubformRow[];
  selection?: {
    id?: string;
    disabled: boolean;
    onChange: (id: string | undefined) => void;
  };
}) {
  return (
    <div
      className="bom-table-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className="bom-table" aria-label={label}>
        <thead>
          <tr>
            {fields.map((field) => (
              <th
                scope="col"
                key={field.link_name}
                className={field.type === 5 ? "bom-number" : undefined}
              >
                {subformLabel(field)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-selected={row.id === selection?.id || undefined}
            >
              {fields.map((field, index) => {
                const rawValue =
                  row.labels?.[field.link_name] ||
                  displayValue(row.values[field.link_name]);
                const value =
                  field.type === 10 ? creatorDate(rawValue, true) : rawValue;
                const cellValue = (
                  <span className="bom-cell-value" title={value || undefined}>
                    {value || "—"}
                  </span>
                );
                return (
                  <td
                    key={field.link_name}
                    className={field.type === 5 ? "bom-number" : undefined}
                  >
                    {selection && index === 0 ? (
                      <label className="bom-row-selection">
                        <input
                          type="checkbox"
                          aria-label={`Select BOM record ${bomRowLabel(row, fields)}`}
                          checked={row.id === selection.id}
                          disabled={selection.disabled}
                          onChange={(event) => {
                            const checkbox = event.currentTarget;
                            selection.onChange(checkbox.checked ? row.id : undefined);
                            if (!checkbox.checked) checkbox.blur();
                          }}
                        />
                        {cellValue}
                      </label>
                    ) : cellValue}
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td
                colSpan={Math.max(fields.length, 1)}
                className="bom-empty"
              >
                No records
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
