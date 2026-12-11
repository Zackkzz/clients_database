import { MeetingToDoField } from "./MeetingToDoField";
import { useConfirmation } from "./useConfirmation";
import { DiscardClientDialog } from "./DiscardClientDialog";
import { FieldInput } from "./SubformFieldInput";
import { ToDoCreateWindow } from "./ToDoCreateWindow";
import { MeetingNoteWindow } from "./MeetingNoteWindow";
import { useCountryStates } from "./useCountryStates";
import { stateSelectionError } from "./form-rules";
import { isCreatorAccessDenied } from "./api";
import {
  createBomSession,
  ParentWorkflowError,
  SubformSaveUnknownError,
} from "./subform-api";
import type { ClientFormContext } from "./client-form-context";
import {
  isVisibleClientSubform,
  isVisibleSubformField,
} from "./subform-workflows";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { BomTable, bomRowLabel } from "./BomTable";
import { subforms, type SubformField } from "./subform-schema";
import { displayValue, type Client } from "./model";
import {
  editableSubformFields,
  initialSubformValues,
  subformDefinition,
  subformLabel,
  subformRowLabel,
  validateSubformValues,
  type SubformRow,
  type SubformEditorData,
  type SubformSnapshot,
  type SubformStore,
  type SubformValue,
} from "./subforms";

type SubformRecordProps = {
  client: Client;
  store: SubformStore;
  refreshVersion: number;
  loadCountryStates: (id: string) => Promise<string[]>;
  onChanged: () => void | Promise<void>;
};

export function SubformEditor({
  formContext,
  contextError = "",
  onEditingChange,
  ...recordProps
}: SubformRecordProps & {
  onEditingChange?: (editing: boolean) => void;
  formContext?: ClientFormContext | null;
  contextError?: string;
}) {
  const [editingSection, setEditingSection] = useState<string>();
  const [showBom, setShowBom] = useState(true);
  const [bomSection, setBomSection] = useState<"BOM" | "BOM_Stack_View">("BOM");
  const [bomAccess, setBomAccess] = useState<boolean>();
  const [bomDetailAllowed, setBomDetailAllowed] = useState(true);
  const [bomActions, setBomActions] = useState<HTMLDivElement | null>(null);
  const bomBodyId = useId();
  const { client, store, refreshVersion } = recordProps;
  const bomSession = useMemo(
    () => createBomSession(store, client.id),
    [store, client.id, refreshVersion],
  );
  const updateBom = useCallback((visible: boolean, detailAllowed?: boolean) => {
    setBomAccess(visible);
    if (detailAllowed === undefined) return;
    setBomDetailAllowed(detailAllowed);
    if (!detailAllowed) setBomSection("BOM_Stack_View");
  }, []);
  const updateEditing = useCallback((section: string, editing: boolean) => {
    setEditingSection((current) => {
      if (editing) return section;
      return current === section ? undefined : current;
    });
  }, []);
  useEffect(() => {
    onEditingChange?.(editingSection !== undefined);
  }, [editingSection, onEditingChange]);

  const visibleSubforms = subforms.filter(({ key }) =>
    isVisibleClientSubform(key, formContext),
  );

  return (
    <>
      <section className="client-subforms" aria-label="Client subforms">
        {formContext === undefined && !contextError && (
          <p role="status">Checking team-dependent sections…</p>
        )}
        {visibleSubforms.map(({ key }) => (
          <SubformSection
            {...recordProps}
            key={key}
            section={key}
            editingBlocked={
              editingSection !== undefined && editingSection !== key
            }
            onEditingChange={updateEditing}
          />
        ))}
      </section>
      <section
        className="client-bom"
        aria-label="Bill of materials"
        hidden={bomAccess !== true}
      >
        <div className="bom-toolbar">
          <button
            className="bom-disclosure"
            type="button"
            aria-expanded={showBom}
            aria-controls={bomBodyId}
            disabled={editingSection !== undefined}
            onClick={() => setShowBom((open) => !open)}
          >
            <Icon name="chevron-down" />
            <span className="subform-panel-title">
              {showBom ? "BOM" : "Show BOM"}
            </span>
          </button>
          {showBom && (
            <fieldset
              className="bom-view-options"
              aria-label="BOM view"
              disabled={editingSection !== undefined}
            >
              <label>
                <input
                  type="radio"
                  name={bomBodyId}
                  checked={bomSection === "BOM"}
                  disabled={!bomDetailAllowed}
                  aria-label="Detail View"
                  onChange={() => setBomSection("BOM")}
                />
                <span>Detail</span>
              </label>
              <label>
                <input
                  type="radio"
                  name={bomBodyId}
                  checked={bomSection === "BOM_Stack_View"}
                  aria-label="Stack View"
                  onChange={() => setBomSection("BOM_Stack_View")}
                />
                <span>Stack</span>
              </label>
            </fieldset>
          )}
          {/* The BOM editor supplies its Add action to the stable toolbar. */}
          {showBom && bomSection === "BOM" && <div ref={setBomActions} />}
        </div>
        <div id={bomBodyId} hidden={!showBom}>
          {!bomDetailAllowed && (
            <p className="bom-view-note">
              Detail View is available for clients with fewer than 300 BOM
              records.
            </p>
          )}
          <SubformSection
            {...recordProps}
            key={bomSection}
            section={bomSection}
            editingBlocked={
              editingSection !== undefined && editingSection !== bomSection
            }
            onEditingChange={updateEditing}
            onBomLoaded={updateBom}
            bomSession={bomSession}
            bomActions={bomActions}
          />
        </div>
      </section>
    </>
  );
}

/** Each section keeps its own rows and draft. File uploads resume without recreating a saved row. */
function SubformSection({
  client,
  store,
  refreshVersion,
  onChanged,
  loadCountryStates,
  section,
  editingBlocked,
  onEditingChange,
  onBomLoaded,
  bomSession,
  bomActions,
}: SubformRecordProps & {
  section: string;
  editingBlocked: boolean;
  onEditingChange: (section: string, editing: boolean) => void;
  onBomLoaded?: (visible: boolean, detailAllowed?: boolean) => void;
  bomSession?: ReturnType<typeof createBomSession>;
  bomActions?: HTMLDivElement | null;
}) {
  const { confirm, confirmation } = useConfirmation();
  const [expanded, setExpanded] = useState(true);
  const rowOpener = useRef<HTMLButtonElement>(null);
  const [discardPrompt, setDiscardPrompt] = useState(false);
  const discardDecision = useRef<((discard: boolean) => void) | null>(null);
  useEffect(() => () => discardDecision.current?.(false), []);
  const [creatingToDo, setCreatingToDo] = useState(false);
  const [snapshot, setSnapshot] = useState<SubformSnapshot>({ rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [visibility, setVisibility] = useState<
    "pending" | "visible" | "restricted"
  >("pending");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Record<string, SubformValue> | null>(null);
  const [editorData, setEditorData] = useState<SubformEditorData>();
  const [editorError, setEditorError] = useState("");
  const [editorRetry, setEditorRetry] = useState(0);
  const [original, setOriginal] = useState<SubformRow>();
  const [selectedBomId, setSelectedBomId] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [savedRow, setSavedRow] = useState<SubformRow>();
  const [attempt, setAttempt] = useState<{ id: string; fingerprint: string }>();
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState("");
  const draftOpen = draft !== null;
  const editing = busy || draftOpen;
  useEffect(() => {
    onEditingChange(section, editing);
    return () => {
      if (editing) onEditingChange(section, false);
    };
  }, [section, editing, onEditingChange]);
  const meetingNote = section === "Meeting_Note";
  const bomDetail = section === "BOM";
  const bomSection = bomDetail || section === "BOM_Stack_View";
  const useRowWindow = meetingNote || bomDetail || !original;
  const rowCount = snapshot.rows.length;
  const displayDefinition =
    snapshot.definition?.key === section
      ? snapshot.definition
      : subformDefinition(section);
  const definition = editorData?.definition ?? displayDefinition;
  const hasCountryState =
    definition.fields.some((field) => field.link_name === "Country") &&
    definition.fields.some((field) => field.link_name === "State");
  const selectedCountry =
    hasCountryState && typeof draft?.Country === "string" ? draft.Country : "";
  const countryStates = useCountryStates(selectedCountry, loadCountryStates);
  const draftFields = definition.fields.map((field) =>
    field.link_name === "State" && hasCountryState
      ? {
          ...field,
          choices: countryStates.choices.map((value) => ({
            value,
            key: value,
          })),
          mandatory: section === "Leads" && countryStates.choices.length > 0,
        }
      : field,
  );
  useEffect(() => {
    let canceled = false;
    setLoading(true);
    setError("");
    const request = bomSession
      ? bomSession.load(section)
      : store.list(client.id, section);
    request
      .then((value) => {
        if (!canceled) {
          setSnapshot(value);
          setVisibility("visible");
          store.prefetchEditor(client.id, section, value);
        }
      })
      .catch((reason) => {
        if (canceled) return;
        if (isCreatorAccessDenied(reason)) {
          setVisibility("restricted");
        } else {
          setVisibility((current) =>
            current === "restricted" ? current : "visible",
          );
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not load subform rows.",
          );
        }
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [client.id, section, store, reload, refreshVersion, bomSession]);
  useEffect(() => {
    if (!draftOpen) return;
    let canceled = false;
    store.loadEditor(client.id, section, snapshot).then(
      (data) => {
        if (!canceled) setEditorData(data);
      },
      (reason) => {
        if (!canceled) {
          setEditorError(
            reason instanceof Error ? reason.message : "Could not load dropdown choices.",
          );
        }
      },
    );
    return () => {
      canceled = true;
    };
  }, [client.id, section, store, snapshot, draftOpen, editorRetry]);
  useEffect(() => {
    if (visibility !== "pending") {
      const available = visibility === "visible";
      onBomLoaded?.(
        available,
        available ? snapshot.bomDetailAllowed : undefined,
      );
    }
  }, [visibility, snapshot.bomDetailAllowed, onBomLoaded]);

  // Keep checking access on drawer refresh even when the section is hidden.
  if (
    visibility !== "visible" ||
    (section === "BOM" && snapshot.bomDetailAllowed === false)
  )
    return null;

  const changed =
    !!draft &&
    (JSON.stringify(draft) !==
      JSON.stringify(
        original?.values ?? initialSubformValues(section, definition.fields),
      ) ||
      Object.keys(files).length > 0);
  async function abandon() {
    if (!draft || (!changed && !savedRow)) return true;
    if (discardDecision.current) return false;
    return new Promise<boolean>((resolve) => {
      discardDecision.current = resolve;
      setDiscardPrompt(true);
    });
  }
  function resolveDiscard(discard: boolean) {
    const resolve = discardDecision.current;
    discardDecision.current = null;
    setDiscardPrompt(false);
    resolve?.(discard);
  }
  function reset() {
    setDraft(null);
    setEditorData(undefined);
    setEditorError("");
    setOriginal(undefined);
    setErrors({});
    setFiles({});
    setSavedRow(undefined);
    setAttempt(undefined);
  }
  async function save() {
    if (!draft || !editorData) return;
    const validation = validateSubformValues(section, draft, draftFields);
    if (hasCountryState) {
      const stateError =
        countryStates.error ||
        (countryStates.loading
          ? "Wait for country states to load."
          : stateSelectionError(
              selectedCountry,
              String(draft.State ?? ""),
              countryStates.choices,
            ));
      if (stateError) validation.State = stateError;
    }
    for (const [field, file] of Object.entries(files)) {
      if (file.size > 50 * 1024 * 1024)
        validation[field] = "Choose a file smaller than 50 MB.";
    }
    setErrors(validation);
    if (Object.keys(validation).length) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const fingerprint = JSON.stringify(draft);
      const requestId =
        attempt?.fingerprint === fingerprint ? attempt.id : crypto.randomUUID();
      setAttempt({ id: requestId, fingerprint });
      bomSession?.invalidate();
      const saved =
        savedRow ??
        (await store.save(client.id, section, draft, original, requestId));
      setSavedRow(saved);
      await onChanged();
      for (const [field, file] of Object.entries(files)) {
        await store.upload(client.id, section, saved, field, file);
        setFiles((old) => {
          const next = { ...old };
          delete next[field];
          return next;
        });
      }
      reset();
      setNotice(original ? "Row updated" : "Row added");
      setReload((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ParentWorkflowError) await onChanged();
      if (!(reason instanceof SubformSaveUnknownError)) setAttempt(undefined);
      setError(
        reason instanceof Error ? reason.message : "Could not save the row.",
      );
    } finally {
      setBusy(false);
    }
  }
  const meetingColumns = definition.fields.filter(
    (field) =>
      isVisibleSubformField("Meeting_Note", field.link_name) &&
      ![24, 19].includes(field.type),
  );
  // Creator date fields are normalized to ISO dates by the subform adapter.
  const meetingRows = [...snapshot.rows].sort((a, b) =>
    String(b.values.Date_field ?? "").localeCompare(
      String(a.values.Date_field ?? ""),
    ),
  );
  const noteValue = (row: SubformRow, field: string) =>
    (row.labels?.[field] || displayValue(row.values[field])).trim() || "-";
  async function deleteMeeting(row: SubformRow) {
    if (
      !(await confirm({
        title: "Delete meeting note?",
        description: `Delete the meeting note for ${client.name} (${noteValue(row, "Date_field")})? It cannot be restored from this widget. Last Meeting and follow-up status will be recalculated from the remaining notes.`,
        confirmLabel: "Delete",
        cancelLabel: "Cancel",
      }))
    )
      return;
    setBusy(true);
    setError("");
    try {
      await store.remove(client.id, section, row);
      await onChanged();
      setNotice("Row deleted");
      setReload((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ParentWorkflowError) await onChanged();
      setError(reason instanceof Error ? reason.message : "Delete failed.");
    } finally {
      setBusy(false);
    }
  }
  const bomFields = bomSection
    ? draftFields.filter(
        (field) =>
          isVisibleSubformField(section, field.link_name) &&
          field.link_name !== "Client" &&
          !(
            field.link_name === "Warranty_Type_Legacy" &&
            draftFields.some(({ link_name }) => link_name === "Warranty_Type")
          ),
      )
    : [];
  const editorFields = editableSubformFields(
    section,
    bomSection ? bomFields : draftFields,
  ).filter(
    (field) =>
      field.link_name !== "State" ||
      !hasCountryState ||
      (!!selectedCountry && (countryStates.loading || countryStates.choices.length > 0)),
  );
  const selectedBomRow = snapshot.rows.find(({ id }) => id === selectedBomId);
  const canSelectBom = bomDetail && !snapshot.readOnlyReason && rowCount > 0;
  const originalRenderEditorField = (field: SubformField) => {
    const waitingForRole = !editorData && section === "Staff" && field.link_name === "Role";
    const waitingForChoices = !editorData && (field.is_lookup_field || waitingForRole);
    const waitingForState = field.link_name === "State" && countryStates.loading;
    const value = draft?.[field.link_name];
    const inputField = waitingForRole && typeof value === "string" && value &&
      !field.choices?.some((choice) => choice.value === value)
      ? { ...field, choices: [...(field.choices ?? []), { key: value, value }] }
      : field;
    const choices = editorData?.options[field.link_name] ?? [];
    const savedId = original?.values[field.link_name];
    const savedLabel = original?.labels?.[field.link_name];
    const options =
      field.is_lookup_field &&
      typeof savedId === "string" &&
      savedLabel &&
      !choices.some(({ id }) => id === savedId)
        ? [...choices, { id: savedId, label: savedLabel }]
        : choices;
    return (
      <div className="subform-field" key={field.link_name}>
        <span>
          {subformLabel(field)}
          {field.mandatory ? " *" : ""}
        </span>
        <FieldInput
          field={inputField}
          value={value}
          options={options}
          inlineLookup={bomDetail && field.link_name === "Original_Product_Model"}
          disabled={busy || !!savedRow || !!attempt || waitingForChoices || waitingForState}
          loading={(waitingForChoices && !editorError) || waitingForState}
          onChange={(value) => {
            setDraft((old) => ({
              ...old,
              [field.link_name]: value,
              ...(field.link_name === "Country" && hasCountryState
                ? { State: "" }
                : {}),
            }));
            setErrors((old) => ({
              ...old,
              [field.link_name]: "",
            }));
          }}
          onFile={(file) =>
            setFiles((old) => {
              const next = { ...old };
              if (file) next[field.link_name] = file;
              else delete next[field.link_name];
              return next;
            })
          }
        />
        {errors[field.link_name] && (
          <small className="error" role="alert">
            {errors[field.link_name]}
          </small>
        )}
      </div>
    );
  };
  function renderRecordActions(row: SubformRow) {
    const label = bomDetail
      ? bomRowLabel(row, bomFields)
      : subformRowLabel(section, row, definition.fields);
    const disabled =
      loading || editing || editingBlocked || !!snapshot.readOnlyReason;
    return (
      <>
        <IconButton
          label={`Edit ${definition.label} row ${label}`}
          icon="edit"
          visibleText={bomDetail ? "Edit" : undefined}
          disabled={disabled}
          onClick={(event) => {
            rowOpener.current = event.currentTarget;
            reset();
            setOriginal(row);
            setDraft(structuredClone(row.values));
            setError("");
            setNotice("");
          }}
        />
        <IconButton
          label={`Delete ${definition.label} row ${label}`}
          icon="trash"
          visibleText={bomDetail ? "Delete" : undefined}
          className="danger"
          disabled={disabled}
          onClick={async () => {
            if (
              !(await confirm({
                title: `Delete ${definition.label.toLowerCase()} record?`,
                description: `Delete this ${definition.label.toLowerCase()} record from ${client.name}? It cannot be restored from this widget.`,
                confirmLabel: "Delete",
                cancelLabel: "Cancel",
              }))
            )
              return;
            setBusy(true);
            setError("");
            try {
              bomSession?.invalidate();
              await store.remove(client.id, section, row);
              if (bomDetail) setSelectedBomId(undefined);
              await onChanged();
              setNotice("Row deleted");
              setReload((value) => value + 1);
            } catch (reason) {
              if (reason instanceof ParentWorkflowError) await onChanged();
              setError(
                reason instanceof Error ? reason.message : "Delete failed.",
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      </>
    );
  }
  const renderEditorField = (field: SubformField) => {
    if (!meetingNote || field.link_name !== "To_Do")
      return originalRenderEditorField(field);
    return (
      <div key={field.link_name}>
        <MeetingToDoField
          value={draft?.To_Do}
          options={editorData?.options.To_Do ?? []}
          loading={!editorData && !editorError}
          disabled={busy || !!savedRow || !!attempt || !editorData}
          onAddNew={store.todoCreator ? () => setCreatingToDo(true) : undefined}
          onChange={(value) => {
            setDraft((old) => ({ ...old, To_Do: value }));
            setErrors((old) => ({ ...old, To_Do: "" }));
          }}
        />
        {errors.To_Do && (
          <small className="error" role="alert">
            {errors.To_Do}
          </small>
        )}
      </div>
    );
  };
  // Group presentation only; metadata still owns visibility, validation and values.
  const noteGroups = [
    {
      name: "Meeting essentials",
      className: "note-essentials",
      fields: ["Date_field", "Topic_Introduced"],
    },
    {
      name: "Meeting context",
      className: "note-context",
      fields: [
        "Market_Feedback_and_Expectations",
        "Opportunities_Strategies_to_Increase_Sungrow_Sales",
        "Current_Challenges",
        "Solutions",
      ],
    },
    {
      name: "Follow-up",
      className: "note-follow-up",
      fields: ["Follow_up_Actions", "To_Do"],
    },
  ];
  const rowEditor = draft ? (
    <form
      className="subform-row-editor"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void save();
      }}
    >
      {!useRowWindow && <h4>Edit {definition.label}</h4>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {countryStates.error && (
        <p role="alert" className="error">
          {countryStates.error}
        </p>
      )}
      {errors.State && (
        <p role="alert" className="error">
          {errors.State}
        </p>
      )}
      {editorError ? (
        <div>
          <p className="error" role="alert">{editorError}</p>
          <button
            type="button"
            onClick={() => {
              setEditorError("");
              setEditorRetry((retry) => retry + 1);
            }}
          >
            Retry loading choices
          </button>
        </div>
      ) : null}
      {meetingNote ? (
        <div className="note-editor-sections">
          {noteGroups.map((group, index) => {
            const fields = group.fields.flatMap((key) =>
              editorFields.filter((field) => field.link_name === key),
            );
            return (
              fields.length > 0 && (
                <section
                  className={group.className}
                  key={group.name}
                  aria-label={group.name}
                >
                  {index > 0 && <h3>{group.name}</h3>}
                  <div className="subform-fields">
                    {fields.map(renderEditorField)}
                  </div>
                </section>
              )
            );
          })}
          <div className="subform-fields">
            {editorFields
              .filter(
                (field) =>
                  !noteGroups.some((group) =>
                    group.fields.includes(field.link_name),
                  ),
              )
              .map(renderEditorField)}
          </div>
        </div>
      ) : (
        <div className="subform-fields">
          {editorFields.map(renderEditorField)}
        </div>
      )}
      {editorData?.warnings?.map((warning) => (
        <p className="muted" key={warning}>
          {warning}
        </p>
      ))}

      <footer>
        <IconButton
          label={meetingNote ? "Cancel note changes" : "Cancel row changes"}
          visibleText={useRowWindow ? "Cancel" : undefined}
          icon="close"
          disabled={busy}
          onClick={cancelRow}
        />
        <IconButton
          label={
            busy
              ? "Saving…"
              : savedRow
                ? "Retry file upload"
                : meetingNote
                  ? "Save note"
                  : "Save row"
          }
          icon="check"
          visibleText={
            useRowWindow
              ? busy
                ? "Saving…"
                : savedRow
                  ? "Retry"
                  : "Save"
              : undefined
          }
          className={original || savedRow ? "primary" : "primary orange-action"}
          type="submit"
          disabled={busy || !editorData}
        />
      </footer>
    </form>
  ) : null;
  async function cancelRow() {
    if (!busy && (await abandon())) {
      const needsReload = !!(error || savedRow || attempt);
      reset();
      setError("");
      if (needsReload) setReload((value) => value + 1);
    }
  }
  const discardDialog = discardPrompt && (
    <DiscardClientDialog
      confirmLabel={savedRow ? "Leave" : "Discard"}
      title={
        savedRow
          ? "Leave unfinished upload?"
          : `Discard ${definition.label.toLowerCase()} changes?`
      }
      description={
        savedRow
          ? "This record is saved, but its file upload is unfinished. Leaving will not delete the saved record."
          : `Your unsaved ${definition.label.toLowerCase()} changes will be lost.`
      }
      onKeep={() => resolveDiscard(false)}
      onDiscard={() => resolveDiscard(true)}
    />
  );
  const addRow = section !== "BOM_Stack_View" && (
    <IconButton
      label={`Add ${definition.label}`}
      icon="plus"
      className={bomSection ? "bom-add" : "subform-section-action"}
      disabled={
        loading ||
        editing ||
        editingBlocked ||
        !!error ||
        !!snapshot.readOnlyReason ||
        !definition.fields.length
      }
      onClick={(event) => {
        rowOpener.current = event.currentTarget;
        reset();
        setDraft(initialSubformValues(section, definition.fields));
        setNotice("");
      }}
    />
  );
  const Panel = bomSection ? "div" : "details";
  const content = (
    <>
      {discardDialog}
      {confirmation}
      {creatingToDo && store.todoCreator && (
        <ToDoCreateWindow
          creator={store.todoCreator}
          onClose={() => setCreatingToDo(false)}
          onCreated={(option) => {
            setEditorData((old) => old && ({
              ...old,
              options: {
                ...old.options,
                To_Do: [...(old.options.To_Do ?? []), option],
              },
            }));
            setDraft((old) =>
              old
                ? {
                    ...old,
                    To_Do: [
                      ...(Array.isArray(old.To_Do)
                        ? old.To_Do
                        : old.To_Do
                          ? [String(old.To_Do)]
                          : []),
                      option.id,
                    ],
                  }
                : old,
            );
            setCreatingToDo(false);
          }}
        />
      )}
      <Panel
        className={bomSection ? "subform-panel bom-panel" : "subform-panel"}
        open={bomSection ? undefined : expanded}
        onToggle={(event) => {
          if (event.currentTarget instanceof HTMLDetailsElement)
            setExpanded(event.currentTarget.open);
        }}
      >
        {!bomSection && (
          <summary
            aria-disabled={editing || undefined}
            onClick={(event) => {
              if (editing) event.preventDefault();
            }}
          >
            <Icon name="chevron-down" />
            <span className="subform-panel-title">{definition.label}</span>
            {!loading && !error && (rowCount > 0 || !expanded) && (
              <span className="subform-panel-count">{rowCount}</span>
            )}
          </summary>
        )}
        <div className="subform-content">
          {bomSection
            ? bomActions && addRow && createPortal(addRow, bomActions)
            : addRow}
          {error && (
            <p role="alert" className="error">
              {savedRow ? "Row saved. File upload is unfinished. " : ""}
              {error}
            </p>
          )}
          {snapshot.readOnlyReason && (
            <p className="muted">{snapshot.readOnlyReason}</p>
          )}
          {notice && (
            <p role="status" className="subform-notice">
              {notice}
            </p>
          )}
          {canSelectBom && selectedBomRow && (
            <div
              className="bom-selection-toolbar"
              role="group"
              aria-label="BOM row actions"
            >
              <span className="bom-selection-status" role="status">
                Selected <strong>{bomRowLabel(selectedBomRow, bomFields)}</strong>
              </span>
              <div className="bom-selection-actions">
                {renderRecordActions(selectedBomRow)}
              </div>
            </div>
          )}
          {loading ? (
            <p role="status">Loading {definition.label}…</p>
          ) : bomSection ? (
            (!error || rowCount > 0 || !!draft) && (
              <BomTable
                label={bomDetail ? "BOM Detail View" : "BOM Stack View"}
                fields={bomFields}
                rows={snapshot.rows}
                selection={
                  canSelectBom
                    ? {
                        id: selectedBomRow?.id,
                        disabled: editing || editingBlocked,
                        onChange: setSelectedBomId,
                      }
                    : undefined
                }
              />
            )
          ) : draft && !useRowWindow ? (
            rowEditor
          ) : meetingNote ? (
            !error && (
              <>
                {meetingRows.length ? (
                  <ol className="meeting-timeline">
                    {meetingRows.map((row) => (
                      <li key={row.id} className="meeting-timeline-entry">
                        <article>
                          <div className="meeting-timeline-heading">
                            <div>
                              <time
                                className="meeting-timeline-date"
                                dateTime={String(row.values.Date_field ?? "")}
                              >
                                {noteValue(row, "Date_field")}
                              </time>
                              <h4>{noteValue(row, "Topic_Introduced")}</h4>
                            </div>
                            <div className="meeting-row-actions">
                              <IconButton
                                label={`Edit Meeting Note ${subformRowLabel(section, row, definition.fields)}`}
                                icon="edit"
                                disabled={
                                  editing ||
                                  editingBlocked ||
                                  !!snapshot.readOnlyReason
                                }
                                onClick={(event) => {
                                  rowOpener.current = event.currentTarget;
                                  reset();
                                  setOriginal(row);
                                  setDraft(structuredClone(row.values));
                                  setNotice("");
                                }}
                              />
                              <IconButton
                                label={`Delete Meeting Note ${subformRowLabel(section, row, definition.fields)}`}
                                icon="trash"
                                className="danger"
                                disabled={
                                  editing ||
                                  editingBlocked ||
                                  !!snapshot.readOnlyReason
                                }
                                onClick={() => void deleteMeeting(row)}
                              />
                            </div>
                          </div>
                          <div className="meeting-timeline-followup">
                            <strong>Follow-up actions</strong>
                            <p>{noteValue(row, "Follow_up_Actions")}</p>
                          </div>
                          <details className="meeting-timeline-details">
                            <summary>Meeting details</summary>
                            <dl>
                              {meetingColumns
                                .filter(
                                  (field) =>
                                    ![
                                      "Date_field",
                                      "Topic_Introduced",
                                      "Follow_up_Actions",
                                    ].includes(field.link_name),
                                )
                                .map((field) => (
                                  <div key={field.link_name}>
                                    <dt>{subformLabel(field)}</dt>
                                    <dd>{noteValue(row, field.link_name)}</dd>
                                  </div>
                                ))}
                            </dl>
                          </details>
                        </article>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="meeting-timeline-empty">
                    <p>No records</p>
                  </div>
                )}
              </>
            )
          ) : (
            !error && (
              <div className="subform-row-list">
                {snapshot.rows.length ? (
                  snapshot.rows.map((row) => (
                    <article key={row.id}>
                      <div>
                        <strong>
                          {subformRowLabel(section, row, definition.fields)}
                        </strong>
                        <p>
                          {definition.fields
                            .filter(
                              (field) =>
                                isVisibleSubformField(
                                  section,
                                  field.link_name,
                                ) &&
                                field.type !== 24 &&
                                field.type !== 19,
                            )
                            .slice(0, 4)
                            .map(
                              (field) =>
                                row.labels?.[field.link_name] ||
                                displayValue(row.values[field.link_name]),
                            )
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      {renderRecordActions(row)}
                    </article>
                  ))
                ) : (
                  <p>No records</p>
                )}
              </div>
            )
          )}
        </div>
      </Panel>
    </>
  );
  return (
    <>
      {content}
      {useRowWindow && draft && (
        <MeetingNoteWindow
          heading={
            meetingNote
              ? undefined
              : `${original ? "Edit" : "Add"} ${definition.label}`
          }
          editing={!!original}
          busy={busy}
          opener={rowOpener.current}
          onClose={cancelRow}
        >
          {rowEditor}
        </MeetingNoteWindow>
      )}
    </>
  );
}
