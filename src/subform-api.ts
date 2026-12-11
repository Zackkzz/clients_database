import { latestMeeting } from "./latest-meeting";
import { createToDoCreator, createDemoToDoCreator } from "./todo-create";
import { bomRelatedValue, buildBomStack } from "./bom-stack";
import { clientEditDefaults } from "./client-load-rules";
import { clientStaffContactPayload } from "./client-load-rules";
import { fetchCountryStates, stateSelectionError } from "./form-rules";
import {
  assertSubformWritable,
  isVisibleSubformField,
} from "./subform-workflows";
import {
  creatorRequest,
  assertSuccess,
  DataError,
  isCreatorAccessDenied,
  loadSdk,
  type CreatorData,
} from "./api";
import {
  getCreatorFormFields,
  type CreatorFieldMetadata,
} from "./form-metadata";
import { subformSources, lookupSources } from "./subform-sources";
import { type SubformDefinition, type SubformField } from "./subform-schema";
import { displayValue } from "./model";
import {
  cleanSubformValues,
  editableSubformFields,
  subformDefinition,
  type SubformRow,
  type SubformEditorData,
  type SubformSnapshot,
  type SubformStore,
  type SubformValue,
} from "./subforms";

const app_name = "sungrowauservice";
const lookupTtlMs = 5 * 60_000;
const lookupCacheLimit = 64;
const clientSubformFields = [
  "ID",
  "Last_Meeting",
  "Accounts",
  ...Object.keys(subformSources).filter(
    (key) => key !== "BOM" && key !== "Meeting_Note",
  ),
];
const systemFields = new Set([
  "ID",
  "Added_User",
  "Added_Time",
  "Modified_User",
  "Modified_Time",
  "Is_Subform",
]);
const supportedTypes = new Set([
  1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 19, 27,
]);
function id(value: unknown): string {
  if (typeof value !== "string" || !/^\d+$/.test(value))
    throw new DataError("Creator returned an invalid record ID.");
  return value;
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function embeddedRows(parent: Record<string, unknown>, field: string) {
  if (!Object.hasOwn(parent, field)) return undefined;
  const rows = parent[field];
  if (rows == null || rows === "") return [];
  if (!Array.isArray(rows) || !rows.every(object))
    throw new DataError(`Creator returned invalid ${field} subform rows.`);
  return rows;
}

function requiredEmbeddedRows(parent: Record<string, unknown>, field: string) {
  const rows = embeddedRows(parent, field);
  if (rows === undefined)
    throw new DataError(
      `This session cannot read ${field} from Client_Legacy.`,
      2898,
    );
  return rows;
}

/** The exported application uses dd/MM/yyyy and 24-hour local time. No UTC conversion. */
export function creatorDate(value: string, outbound: boolean): string {
  if (!value) return "";
  const match = outbound
    ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2})(?::\d{2})?)?$/.exec(value)
    : /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}:\d{2})(?::\d{2})?)?$/.exec(value);
  if (!match) return value;
  return outbound
    ? `${match[3]}/${match[2]}/${match[1]}${match[4] ? " " + match[4] + ":00" : ""}`
    : `${match[3]}-${match[2]}-${match[1]}${match[4] ? "T" + match[4] : ""}`;
}
function lookupLabel(row: Record<string, unknown>): string {
  const preferred = [
    "display_value",
    "Name",
    "Business_Name",
    "Staff_name",
    "Warranty_Type",
    "Country",
    "Site_Address",
    "Project_ID",
    "C4_Number",
    "PO_Number",
    "Product_Model",
    "Model",
    "Subject_field",
    "Task",
  ];
  for (const field of preferred)
    if (row[field]) return displayValue(row[field]);
  return (
    displayValue(
      Object.entries(row).find(
        ([key, value]) =>
          !systemFields.has(key) &&
          key !== "Client" &&
          value &&
          !Array.isArray(value),
      )?.[1],
    ) || String(row.ID)
  );
}

export class SubformSaveUnknownError extends DataError {}
export class ParentWorkflowError extends SubformSaveUnknownError {}
class SubformWriteMetadataError extends DataError {}

function bomStackSnapshot(rows: Record<string, unknown>[]): SubformSnapshot {
  return {
    definition: subformDefinition("BOM_Stack_View"),
    bomDetailAllowed: rows.length < 300,
    rows: buildBomStack(rows),
  };
}

/** Keep one BOM request for an open Client, shared by both display modes. */
export function createBomSession(store: SubformStore, clientId: string) {
  let request: ReturnType<SubformStore["listBom"]> | undefined;
  return {
    async load(section: string) {
      request ??= store.listBom(clientId);
      const { detail, stack } = await request;
      if (section === "BOM_Stack_View") return stack;
      if (detail.status === "rejected") throw detail.reason;
      return detail.value;
    },
    invalidate() {
      request = undefined;
    },
  };
}

/** Standard Creator APIs only. Lookup/report permissions remain those of the portal user. */
export function createPortalSubformStore(
  getApi: () => Promise<CreatorData> = loadSdk,
  uploadFile: (config: Record<string, unknown>) => Promise<unknown> = async (
    config,
  ) => {
    await loadSdk();
    const api = window.ZOHO?.CREATOR?.FILE;
    if (!api)
      throw new DataError(
        "File upload is unavailable in this Creator session.",
      );
    return api.uploadFile(config);
  },
  getFields: (
    form: string,
  ) => Promise<CreatorFieldMetadata[]> = getCreatorFormFields,
): SubformStore {
  const definitions = new Map<string, SubformDefinition>();
  let clientMetadata: Promise<CreatorFieldMetadata[]> | undefined;
  function getClientFields() {
    clientMetadata ??= getFields("Client").catch((error) => {
      clientMetadata = undefined;
      throw error;
    });
    return clientMetadata;
  }
  let bomMetadata: Promise<CreatorFieldMetadata[]> | undefined;
  function getBomFields() {
    bomMetadata ??= getFields(subformSources.BOM.form).catch((error) => {
      bomMetadata = undefined;
      throw error;
    });
    return bomMetadata;
  }
  // Do not retry a possibly committed create. Creator's form API has no idempotency key.
  const attempts = new Map<
    string,
    {
      fingerprint: string;
      result?: SubformRow;
      unknown?: boolean;
      parentError?: ParentWorkflowError;
    }
  >();
  async function records(
    report_name: string,
    criteria?: string,
    fields?: string,
  ) {
    const api = await getApi();
    const all: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await creatorRequest(
        api.getRecords({
          app_name,
          report_name,
          ...(fields
            ? { field_config: "custom", fields }
            : { field_config: "all" }),
          max_records: 1000,
          ...(criteria ? { criteria } : {}),
          ...(cursor ? { record_cursor: cursor } : {}),
        }),
      );
      if ([3100, 9280].includes(result.code) && !cursor) return [];
      assertSuccess(result);
      if (!Array.isArray(result.data))
        throw new DataError("Creator returned invalid subform records.");
      all.push(...result.data);
      cursor = result.record_cursor;
      if ((result.more_records && !cursor) || (cursor && seen.has(cursor)))
        throw new DataError("Creator returned incomplete subform pagination.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return all;
  }
  type LookupRead = {
    report: string;
    expires: number;
    request: ReturnType<typeof records>;
  };
  const lookupReads = new Map<string, LookupRead>();
  function invalidateLookupReport(report: string) {
    for (const [key, entry] of lookupReads)
      if (entry.report === report) lookupReads.delete(key);
  }
  function lookupRecords(report: string, criteria?: string, fields?: string) {
    const key = JSON.stringify([report, criteria, fields]);
    const existing = lookupReads.get(key);
    if (existing && existing.expires > Date.now()) return existing.request;
    lookupReads.delete(key);
    // Keep successful reads within this widget session. A denied or failed request
    // is retryable, and a response that started before invalidation stays evicted.
    const entry: LookupRead = {
      report,
      expires: Infinity,
      request: records(report, criteria, fields).then(
        (rows) => {
          entry.expires = Date.now() + lookupTtlMs;
          return rows;
        },
        (error) => {
          if (lookupReads.get(key) === entry) lookupReads.delete(key);
          throw error;
        },
      ),
    };
    lookupReads.set(key, entry);
    if (lookupReads.size > lookupCacheLimit) {
      const oldest = lookupReads.keys().next().value;
      if (oldest !== undefined) lookupReads.delete(oldest);
    }
    return entry.request;
  }
  async function definition(key: string) {
    const base = subformDefinition(key);
    if (definitions.has(key)) return definitions.get(key)!;
    const source = subformSources[key];
    const metadata =
      key === "BOM"
        ? await getBomFields()
        : source
          ? await getFields(source.form)
          : await getClientFields();
    if (
      source &&
      !metadata.some(
        (field) => field.link_name === "Client" && field.is_lookup_field,
      )
    ) {
      throw new SubformWriteMetadataError(
        "The source form no longer exposes its Client lookup. Check the form configuration.",
      );
    }
    const embedded = metadata.find((field) => field.link_name === key);
    const fields = source ? metadata : embedded?.fields;
    if (!Array.isArray(fields))
      throw new DataError(
        "Creator did not return the subform field definitions.",
      );
    const result: SubformDefinition = {
      ...base,
      form: source?.form ?? base.form,
      fields: fields
        .filter(
          (field: SubformField) =>
            !systemFields.has(field.link_name) &&
            field.link_name !== "Client" &&
            isVisibleSubformField(key, field.link_name),
        )
        .map((field: SubformField) => ({ ...field })),
    };
    definitions.set(key, result);
    return result;
  }
  async function bomReportRows(clientId: string) {
    // Stack View can use the report even when form metadata for Detail View is unavailable.
    const metadata = await getBomFields().catch(
      () => subformDefinition("BOM").fields,
    );
    const fields = metadata
      .filter(({ type }) => type !== 24) // Add Notes is form copy without a record value.
      .map(({ link_name }) => link_name);
    // Read the BOM form's fields independently of which columns either view renders.
    // Creator's "all" projection would use the report layouts instead.
    const requested = new Set([
      "ID",
      "C4",
      "Site",
      "Original_Product_Code",
      "Dispatch_Date",
      ...fields,
    ]);
    return records(
      subformSources.BOM.report,
      `Client == ${id(clientId)}`,
      [...requested].join(","),
    );
  }
  function meetingReportRows(clientId: string) {
    return records(subformSources.Meeting_Note.report, `Client == ${id(clientId)}`);
  }
  function decode(
    record: Record<string, unknown>,
    def: SubformDefinition,
  ): SubformRow {
    const values: Record<string, SubformValue> = {};
    const labels: Record<string, string> = {};
    for (const field of def.fields) {
      const raw = record[field.link_name];
      if (
        def.key === "BOM" &&
        (field.link_name === "C4_Number_Project" || field.link_name === "Site_Project")
      ) {
        const label = bomRelatedValue(record, field.link_name);
        if (label) labels[field.link_name] = label;
      }
      if (raw == null) continue;
      if (field.is_lookup_field) {
        const ids = (Array.isArray(raw) ? raw : [raw])
          .map((item) => (object(item) ? String(item.ID ?? "") : String(item)))
          .filter(Boolean);
        values[field.link_name] = [14, 15].includes(field.type)
          ? ids
          : (ids[0] ?? "");
        labels[field.link_name] = displayValue(raw);
      } else if ([14, 15].includes(field.type))
        values[field.link_name] = Array.isArray(raw)
          ? raw.map(String)
          : [String(raw)];
      else if (field.type === 16)
        values[field.link_name] = raw === true || raw === "true";
      else if ([10, 11].includes(field.type))
        values[field.link_name] = creatorDate(String(raw), false);
      else values[field.link_name] = displayValue(raw);
    }
    return {
      id: id(record.ID),
      revision: JSON.stringify(values),
      values,
      labels,
    };
  }
  async function readClientSubforms(clientId: string) {
    const criteria = `ID == ${id(clientId)}`;
    const parents = await records(
      "Client_Legacy",
      criteria,
      clientSubformFields.join(","),
    );
    if (parents.length !== 1 || parents[0].ID !== clientId)
      throw new DataError(
        "This Client is not accessible in your portal session.",
      );
    return parents[0];
  }
  const pendingListParents = new Map<string, ReturnType<typeof readClientSubforms>>();
  function readClientSubformsForList(clientId: string) {
    const pending = pendingListParents.get(clientId);
    if (pending) return pending;
    // Expanded sections share one parent response. Writes read it afresh.
    const request = readClientSubforms(clientId).finally(() =>
      pendingListParents.delete(clientId),
    );
    pendingListParents.set(clientId, request);
    return request;
  }
  function directReportRows(clientId: string, key: string) {
    if (key === "BOM" || key === "BOM_Stack_View") return bomReportRows(clientId);
    if (key === "Meeting_Note") return meetingReportRows(clientId);
  }
  function rowsFor(clientId: string, key: string, parent: Record<string, unknown>) {
    return directReportRows(clientId, key) ?? requiredEmbeddedRows(parent, key);
  }
  async function syncParent(
    clientId: string,
    meeting?: SubformRow,
    deletedMeetingId?: string,
  ) {
    const api = await getApi();
    try {
      const data: Record<string, unknown> = clientEditDefaults();
      if (meeting?.values.Date_field || deletedMeetingId) {
        const parent = await readClientSubforms(clientId);
        const notes = await meetingReportRows(clientId);
        // Include the confirmed row directly: report reads may lag behind creation.
        const candidates = notes
          .filter(
            (row) => row.ID !== meeting?.id && row.ID !== deletedMeetingId,
          )
          .map((row) => ({
            id: id(row.ID),
            date: displayValue(row.Date_field),
          }));
        if (meeting)
          candidates.push({
            id: meeting.id,
            date: String(meeting.values.Date_field),
          });
        // Report visibility can omit a linked note; retain a readable later parent
        // lookup rather than moving Last_Meeting backwards based on a partial list.
        const previous = parent.Last_Meeting;
        if (
          previous &&
          typeof previous === "object" &&
          !Array.isArray(previous)
        ) {
          const lookup = previous as Record<string, unknown>;
          if (
            lookup.ID &&
            lookup.ID !== meeting?.id &&
            lookup.ID !== deletedMeetingId &&
            !candidates.some((row) => row.id === lookup.ID)
          )
            candidates.push({ id: id(lookup.ID), date: displayValue(lookup) });
        }
        data.Last_Meeting = latestMeeting(candidates);
      }
      assertSuccess(
        await creatorRequest(
          api.updateRecordById({
            app_name,
            report_name: "Client_Legacy",
            id: clientId,
            payload: { data },
          }),
          true,
        ),
      );
    } catch (reason) {
      throw new ParentWorkflowError(
        `The related row was saved, but the Client workflow update did not complete successfully. Refresh and check the Client before making another change. ${reason instanceof Error ? reason.message : ""}`,
      );
    }
  }
  function clientChoiceDefinition(
    base: SubformDefinition,
    parent: Record<string, unknown>,
  ) {
    if (base.key !== "BOM" && base.key !== "Project_Documents") return base;
    const def = structuredClone(base);
    function setChoices(linkName: string, values: string[]) {
      const field = def.fields.find((item) => item.link_name === linkName);
      if (field)
        field.choices = [...new Set(values.filter(Boolean))].map((value) => ({
          value,
          key: value,
        }));
    }
    const c4s = embeddedRows(parent, "C4") ?? [];
    setChoices(
      def.key === "BOM" ? "C4_Number_Project" : "C4_Project",
      c4s.map((row) => displayValue(row.C4_Number).trim()),
    );
    if (def.key === "BOM") {
      const sites = embeddedRows(parent, "Site") ?? [];
      setChoices(
        "Site_Project",
        sites.map((row) => displayValue(row.Site_Address)),
      );
    }
    return def;
  }
  async function staffRoleDefinition(
    base: SubformDefinition,
    fallbackRoles: () => string[],
    readRoles: typeof records,
  ) {
    const role = staffRoleField(base);
    if (!role) return base;
    // The native role picker uses distinct roles across clients.
    const roles = await readRoles("Client_Staffs", undefined, "Role")
      .then((rows) => rows.map((row) => displayValue(row.Role)))
      .catch((error) => {
        if (!isCreatorAccessDenied(error)) throw error;
        return fallbackRoles();
      });
    const choices = [...new Set([
      ...(role.choices ?? []).map(({ value }) => value),
      ...roles,
    ].filter(Boolean))].map((value) => ({ value, key: value }));
    return {
      ...base,
      fields: base.fields.map((field) => field === role ? { ...field, choices } : field),
    };
  }
  function staffRoleField(def: SubformDefinition) {
    return def.key === "Staff" ? def.fields.find(({ link_name }) => link_name === "Role") : undefined;
  }
  function assertCurrentRow(
    rows: Record<string, unknown>[],
    def: SubformDefinition,
    existing: SubformRow,
  ) {
    const rowId = id(existing.id);
    const matches = rows.filter((row) => row.ID === rowId);
    if (
      matches.length !== 1 ||
      decode(matches[0], def).revision !== existing.revision
    )
      throw new DataError(
        "This row changed or is no longer available. Reload before saving.",
      );
  }
  const completedDeletes = new Map<string, ParentWorkflowError | null>();
  async function subformSnapshot(
    key: string,
    parent: Record<string, unknown>,
    rawRows: Record<string, unknown>[],
  ): Promise<SubformSnapshot> {
    const source = subformSources[key];
    if (key === "BOM" && rawRows.length >= 300)
      return {
        definition: subformDefinition(key),
        rows: [],
        bomDetailAllowed: false,
        readOnlyReason:
          "This Client has 300 or more BOM records. Use Stack View.",
      };
    let metadataRestricted = false;
    const base = await definition(key).catch((error) => {
      if (
        !isCreatorAccessDenied(error) &&
        !(error instanceof SubformWriteMetadataError)
      )
        throw error;
      metadataRestricted = true;
      const fallback = subformDefinition(key);
      return {
        ...fallback,
        fields: fallback.fields.filter((field) =>
          isVisibleSubformField(key, field.link_name),
        ),
      };
    });
    const def = metadataRestricted ? base : clientChoiceDefinition(base, parent);
    if (!source) {
      return {
        definition: def,
        rows: rawRows.map((record) => decode(record, def)),
        readOnlyReason: "This inline subform is read-only in the widget.",
      };
    }
    const unsupported = def.fields.filter(
      (field) => field.mandatory && !supportedTypes.has(field.type),
    );
    const displayFields = def.fields.filter((field) =>
      supportedTypes.has(field.type),
    );
    // Report values can be readable even when form metadata omits the field.
    const reportOnlyDispatchDate =
      key === "BOM" &&
      !displayFields.some((field) => field.link_name === "Dispatch_Date") &&
      rawRows.some((record) => Object.hasOwn(record, "Dispatch_Date"));
    if (reportOnlyDispatchDate) {
      const status = displayFields.findIndex((field) => field.link_name === "Status");
      displayFields.splice(status < 0 ? displayFields.length : status, 0, {
        link_name: "Dispatch_Date",
        display_name: "Dispatch Date",
        type: 10,
        readOnly: true,
      });
    }
    const readOnlyReason = metadataRestricted
      ? "This session can view the rows. Editing requires access to the related form."
      : unsupported.length
        ? `Required fields need controls not supported yet: ${unsupported.map((field) => field.display_name).join(", ")}.`
        : undefined;
    return {
      rows: rawRows.map((record) => {
        const row = decode(record, def);
        if (reportOnlyDispatchDate) {
          row.labels = {
            ...row.labels,
            Dispatch_Date: displayValue(record.Dispatch_Date),
          };
        }
        return row;
      }),
      definition: {
        ...def,
        fields: displayFields,
      },
      ...(key === "BOM" ? { bomDetailAllowed: true } : {}),
      readOnlyReason,
    };
  }
  async function loadEditor(
    clientId: string,
    key: string,
    snapshot: SubformSnapshot,
  ): Promise<SubformEditorData> {
    const editable = editorDefinition(key, snapshot);
    if (!editable)
      throw new DataError("This section is read-only in your portal session.");
    const [def, results] = await Promise.all([
      staffRoleDefinition(
        editable,
        () => snapshot.rows.map((row) => row.labels?.Role || displayValue(row.values.Role)),
        lookupRecords,
      ),
      Promise.all(editorLookupFields(clientId, editable)
        .map(async ({ field, report, criteria, toDo }) => {
          if (!report)
            return { warning: `Lookup choices for ${field.display_name} are unavailable.` };
          try {
            const choices = await lookupRecords(report, criteria);
            return {
              field: field.link_name,
              choices: choices.map((row) => ({
                id: id(row.ID),
                label: toDo ? displayValue(row.Subject_field) || id(row.ID) : lookupLabel(row),
              })),
            };
          } catch {
            return { warning: `Cannot load ${field.display_name} choices. Check access to ${report}.` };
          }
        })),
    ]);
    const options: SubformEditorData["options"] = {};
    const warnings: string[] = [];
    for (const result of results) {
      if (result.choices) options[result.field] = result.choices;
      else warnings.push(result.warning);
    }
    return { definition: def, options, warnings };
  }
  function editorDefinition(key: string, snapshot: SubformSnapshot) {
    return subformSources[key] && !snapshot.readOnlyReason && snapshot.definition?.key === key
      ? snapshot.definition
      : undefined;
  }
  function editorLookupFields(clientId: string, def: SubformDefinition) {
    return editableSubformFields(def.key, def.fields)
      .filter((field) => field.is_lookup_field)
      .map((field) => {
        // Match the native Meeting Note lookup: this Client or unassigned tasks.
        const toDo = def.key === "Meeting_Note" && field.link_name === "To_Do";
        return {
          field,
          report: lookupSources[`${def.form}.${field.link_name}`]?.report,
          criteria: toDo ? `(Client == ${id(clientId)} || Client == null)` : undefined,
          toDo,
        };
      });
  }
  const todoCreator = createToDoCreator(getApi, getFields, lookupRecords);
  return {
    todoCreator: {
      load: todoCreator.load,
      async save(fields, values) {
        try {
          return await todoCreator.save(fields, values);
        } finally {
          invalidateLookupReport("To_Do_List");
        }
      },
    },
    prefetchEditor(clientId, key, snapshot) {
      const def = editorDefinition(key, snapshot);
      if (!def) return;
      const requests = editorLookupFields(clientId, def).flatMap(({ report, criteria }) =>
        report ? [lookupRecords(report, criteria)] : [],
      );
      if (staffRoleField(def)) requests.push(lookupRecords("Client_Staffs", undefined, "Role"));
      // The editor attaches to the same requests. Failures are evicted and can
      // be retried when the editor opens, without affecting the visible rows.
      void Promise.allSettled(requests);
    },
    loadEditor,
    clearEditorCache() {
      lookupReads.clear();
    },
    async list(clientId, key) {
      const [parent, reportRows] = await Promise.all([
        readClientSubformsForList(clientId),
        directReportRows(clientId, key),
      ]);
      const rows = reportRows ?? requiredEmbeddedRows(parent, key);
      if (key === "BOM_Stack_View") return bomStackSnapshot(rows);
      return subformSnapshot(key, parent, rows);
    },
    async listBom(clientId) {
      const [parent, rows] = await Promise.all([
        readClientSubformsForList(clientId),
        bomReportRows(clientId),
      ]);
      const [detail] = await Promise.allSettled([
        subformSnapshot("BOM", parent, rows),
      ]);
      return { detail, stack: bomStackSnapshot(rows) };
    },
    async save(
      clientId,
      key,
      values,
      existing,
      requestId = crypto.randomUUID(),
    ) {
      const priorFailure = attempts.get(requestId)?.parentError;
      if (priorFailure) throw priorFailure;
      assertSubformWritable(key);
      const source = subformSources[key];
      if (!source)
        throw new DataError(
          "This inline subform has no standalone form for Create Record.",
        );
      const base = await definition(key);
      const parent = await readClientSubforms(clientId);
      const currentRows =
        key === "BOM" || existing
          ? await rowsFor(clientId, key, parent)
          : undefined;
      if (key === "BOM" && (currentRows?.length ?? 0) >= 300)
        throw new DataError(
          "This Client has 300 or more BOM records. Use BOM Stack View.",
        );
      const def = await staffRoleDefinition(
        clientChoiceDefinition(base, parent),
        () => (embeddedRows(parent, "Staff") ?? []).map((row) => displayValue(row.Role)),
        records,
      );
      let fields = def.fields;
      if (
        fields.some((field) => field.link_name === "Country") &&
        fields.some((field) => field.link_name === "State")
      ) {
        const country = String(values.Country ?? "");
        const states = await fetchCountryStates(country, getApi);
        const invalid = stateSelectionError(
          country,
          String(values.State ?? ""),
          states,
        );
        if (invalid) throw new DataError(invalid);
        fields = fields.map((field) =>
          field.link_name === "State"
            ? {
                ...field,
                choices: states.map((value) => ({ value, key: value })),
                mandatory: key === "Leads" && states.length > 0,
              }
            : field,
        );
      }
      for (const field of fields) {
        if (
          (key === "Project_Documents" && field.link_name === "C4_Project") ||
          (key === "BOM" &&
            ["C4_Number_Project", "Site_Project"].includes(field.link_name))
        ) {
          const value = values[field.link_name];
          if (
            value &&
            value !== existing?.values[field.link_name] &&
            !field.choices?.some((choice) => choice.value === value)
          )
            throw new DataError(
              `Choose ${field.display_name} from this Client's related records.`,
            );
          if (
            value &&
            value === existing?.values[field.link_name] &&
            !field.choices?.some((choice) => choice.value === value)
          )
            field.choices = [
              ...(field.choices ?? []),
              { key: String(value), value: String(value) },
            ];
        }
      }
      const cleaned = cleanSubformValues(key, values, fields);
      const fingerprint = JSON.stringify([
        clientId,
        key,
        existing?.id,
        cleaned,
      ]);
      const previous = attempts.get(requestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new DataError("Start a new save after changing the draft.");
        if (previous.parentError) throw previous.parentError;
        if (previous.result) return structuredClone(previous.result);
        throw new SubformSaveUnknownError(
          "The previous save may have completed. Refresh and check the rows before creating again.",
        );
      }
      if (existing) assertCurrentRow(currentRows ?? [], base, existing);
      const data: Record<string, unknown> = {
        ...(key === "Staff" ? clientStaffContactPayload(cleaned) : cleaned),
        Client: clientId,
      };
      if (key === "Meeting_Note") data.Is_Subform = true;
      for (const field of def.fields)
        if (
          [10, 11].includes(field.type) &&
          typeof data[field.link_name] === "string"
        )
          data[field.link_name] = creatorDate(
            data[field.link_name] as string,
            true,
          );
      const api = await getApi();
      attempts.set(requestId, { fingerprint, unknown: true });
      try {
        // Omit skip_workflow: Creator runs the form's supported validation/success workflows.
        const response = await creatorRequest(
          existing
            ? api.updateRecordById({
                app_name,
                report_name: source.report,
                id: existing.id,
                payload: { data },
              })
            : api.addRecords({
                app_name,
                form_name: source.form,
                payload: { data },
              }),
          true,
        ).finally(() => {
          invalidateLookupReport(source.report);
          if (key === "Meeting_Note") invalidateLookupReport("To_Do_List");
        });
        assertSuccess(response);
        const item = response.result?.[0]?.data ?? response.data;
        const record = Array.isArray(item) ? item[0] : item;
        const saved: SubformRow = {
          id: existing?.id ?? id(record?.ID),
          revision: JSON.stringify(cleaned),
          values:
            key === "Staff"
              ? (Object.fromEntries(
                  Object.entries(cleaned).map(([field, value]) => [
                    field,
                    data[field] ?? value,
                  ]),
                ) as Record<string, SubformValue>)
              : cleaned,
        };
        saved.revision = JSON.stringify(saved.values);
        attempts.set(requestId, { fingerprint, result: saved });
        try {
          await syncParent(
            clientId,
            key === "Meeting_Note" ? saved : undefined,
          );
        } catch (reason) {
          const failure = reason as ParentWorkflowError;
          attempts.set(requestId, {
            fingerprint,
            result: saved,
            parentError: failure,
          });
          throw failure;
        }
        return saved;
      } catch (error) {
        if (error instanceof ParentWorkflowError) throw error;
        if (
          error instanceof DataError &&
          typeof error.code === "number" &&
          error.code !== 3000
        ) {
          attempts.delete(requestId);
          throw error;
        }
        throw new SubformSaveUnknownError(
          `Save outcome is uncertain. Refresh and check before creating again. ${error instanceof Error ? error.message : ""}`,
        );
      }
    },
    async remove(clientId, key, existing) {
      const deleteKey = JSON.stringify([
        clientId,
        key,
        existing.id,
        existing.revision,
      ]);
      if (completedDeletes.has(deleteKey)) {
        const failure = completedDeletes.get(deleteKey);
        if (failure) throw failure;
        return;
      }
      assertSubformWritable(key);
      const source = subformSources[key];
      if (!source)
        throw new DataError(
          "Inline subform deletion is unavailable through a standalone form.",
        );
      const def = await definition(key);
      const parent = await readClientSubforms(clientId);
      assertCurrentRow(await rowsFor(clientId, key, parent), def, existing);
      const api = await getApi();
      assertSuccess(
        await creatorRequest(
          api.deleteRecordById({
            app_name,
            report_name: source.report,
            id: existing.id,
            payload: {},
          }),
          true,
        ).finally(() => {
          invalidateLookupReport(source.report);
          if (key === "Meeting_Note") invalidateLookupReport("To_Do_List");
        }),
      );
      completedDeletes.set(deleteKey, null);
      try {
        await syncParent(
          clientId,
          undefined,
          key === "Meeting_Note" ? existing.id : undefined,
        );
      } catch (reason) {
        const failure = new ParentWorkflowError(
          `The related row was deleted, but the Client workflow update failed. Refresh and check the Client. ${reason instanceof Error ? reason.message : ""}`,
        );
        completedDeletes.set(deleteKey, failure);
        throw failure;
      }
    },
    async upload(clientId, key, existing, field, file) {
      const def = await definition(key);
      const source = subformSources[key];
      if (
        !source ||
        !def.fields.some((item) => item.link_name === field && item.type === 19)
      )
        throw new DataError("Unknown file field.");
      if (file.size > 50 * 1024 * 1024)
        throw new DataError("The file must be 50 MB or smaller.");
      const parent = await readClientSubforms(clientId);
      const rows = await rowsFor(clientId, key, parent);
      const rowId = id(existing.id);
      if (rows.filter((row) => row.ID === rowId).length !== 1)
        throw new DataError("This row does not belong to the selected Client.");
      assertSuccess(
        await creatorRequest(
          uploadFile({
            app_name,
            report_name: source.report,
            id: existing.id,
            field_name: field,
            file,
          }) as Parameters<typeof creatorRequest>[0],
          true,
        ),
      );
    },
  };
}
/** Session-only demo store exercises identical draft validation without touching Creator. */
export function createDemoSubformStore(): SubformStore {
  const todos: { id: string; label: string }[] = [];
  const data = new Map<string, SubformSnapshot>();
  const responses = new Map<string, SubformRow | true>();
  function snapshot(client: string, form: string) {
    subformDefinition(form);
    const key = client + ":" + form;
    if (!data.has(key)) data.set(key, { rows: [] });
    return data.get(key)!;
  }
  function check(rows: SubformRow[], current: SubformRow) {
    const found = rows.find((row) => row.id === current.id);
    if (!found || found.revision !== current.revision)
      throw new DataError("This row changed. Reload before saving.");
  }
  async function list(client: string, form: string): Promise<SubformSnapshot> {
    if (form === "BOM_Stack_View") {
      const rows = snapshot(client, "BOM").rows;
      return bomStackSnapshot(
        rows.map(({ values, labels }) => ({
          ...values,
          Original_Product_Model: values.Original_Product_Model
            ? {
                ID: values.Original_Product_Model,
                display_value:
                  labels?.Original_Product_Model ??
                  values.Original_Product_Model,
              }
            : values.Original_Product_Model,
        })),
      );
    }
    const result = structuredClone(snapshot(client, form));
    if (form === "BOM") result.bomDetailAllowed = result.rows.length < 300;
    return result;
  }
  return {
    todoCreator: createDemoToDoCreator((option) => todos.push(option)),
    list,
    prefetchEditor() {},
    async loadEditor(_client, form) {
      const options: SubformEditorData["options"] = {};
      for (const field of subformDefinition(form).fields) {
        if (field.is_lookup_field)
          options[field.link_name] = field.link_name === "Country"
            ? [
                { id: "demo-au", label: "Australia" },
                { id: "demo-nz", label: "New Zealand" },
              ]
            : [
                { id: "demo-option-1", label: "Demo option 1" },
                { id: "demo-option-2", label: "Demo option 2" },
              ];
      }
      if (form === "Meeting_Note")
        options.To_Do = [...(options.To_Do ?? []), ...todos];
      return { options };
    },
    clearEditorCache() {},
    async listBom(client) {
      const [detail] = await Promise.allSettled([list(client, "BOM")]);
      return { detail, stack: await list(client, "BOM_Stack_View") };
    },
    async save(
      client,
      form,
      values,
      existing,
      requestId = crypto.randomUUID(),
    ) {
      assertSubformWritable(form);
      const cacheKey = client + ":" + form + ":" + requestId;
      if (responses.has(cacheKey))
        return structuredClone(responses.get(cacheKey) as SubformRow);
      const store = snapshot(client, form);
      if (existing) check(store.rows, existing);
      const saved = {
        id: existing?.id ?? crypto.randomUUID(),
        revision: crypto.randomUUID(),
        values: cleanSubformValues(form, values),
      };
      store.rows = existing
        ? store.rows.map((row) => (row.id === existing.id ? saved : row))
        : [...store.rows, saved];
      responses.set(cacheKey, saved);
      return structuredClone(saved);
    },
    async remove(client, form, existing, requestId = crypto.randomUUID()) {
      assertSubformWritable(form);
      const key = client + ":" + form + ":" + requestId;
      if (responses.has(key)) return;
      const store = snapshot(client, form);
      check(store.rows, existing);
      store.rows = store.rows.filter((row) => row.id !== existing.id);
      responses.set(key, true);
    },
    async upload(client, form, existing, field, file) {
      const store = snapshot(client, form);
      const saved = store.rows.find((row) => row.id === existing.id);
      if (!saved) throw new DataError("Row not found.");
      saved.values[field] = file.name;
      saved.revision = crypto.randomUUID();
    },
  };
}
