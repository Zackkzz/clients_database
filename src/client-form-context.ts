import {
  assertSuccess,
  creatorError,
  creatorRequest,
  DataError,
  loadSdk,
  responseBody,
  withTimeout,
  type CreatorData,
} from "./api";
import { classifyTeam } from "./team-reference";

export type ClientFormContext = ReturnType<typeof classifyTeam>;
type TeamApi = Pick<CreatorData, "invokeCustomApi"> &
  Partial<Pick<CreatorData, "getRecords">>;

/** Share one lookup for the widget lifetime, clearing failures only on an explicit retry. */
export function createClientFormContextLoader(
  fetchContext: () => Promise<ClientFormContext | null>,
) {
  let request: Promise<ClientFormContext | null> | undefined;
  let failed = false;

  return {
    load() {
      request ??= fetchContext().catch((error: unknown) => {
        failed = true;
        throw error;
      });
      return request;
    },
    clearFailure() {
      if (!failed) return false;
      request = undefined;
      failed = false;
      return true;
    },
  };
}

/** Resolve the portal user's Team through the get_team Creator Custom API. */
export async function fetchClientFormContext(
  getApi: () => Promise<TeamApi> = loadSdk,
  getLogin: () => Promise<string | undefined> = async () =>
    (await window.ZOHO?.CREATOR?.UTIL?.getInitParams())?.loginUser,
  publicKey = import.meta.env?.VITE_ZOHO_GET_TEAM_PUBLIC_KEY,
): Promise<ClientFormContext | null> {
  const api = await getApi();
  const invokeCustomApi = api.invokeCustomApi?.bind(api);
  if (!invokeCustomApi)
    throw new DataError(
      "The Zoho widget SDK cannot load your staff team. Reload the portal page.",
    );
  const key = publicKey?.trim();
  if (!key)
    throw new DataError("Set PUBLIC_KEY in .env before packaging the widget.");

  const login = (await withTimeout(getLogin()))?.trim();
  if (!login || login === "Public")
    throw new DataError("Cannot identify the signed-in Zoho portal user.");

  const getTeam = async (username: string) => {
    const response = responseBody(
      await withTimeout(
        invokeCustomApi({
          workspace_name: "sungrowpower",
          api_name: "get_team",
          http_method: "GET",
          public_key: key,
          // Creator appends this value to the URL, so an object becomes [object Object].
          query_params: new URLSearchParams({ username }).toString(),
        }),
      ).catch((reason: unknown) => {
        throw creatorError(reason);
      }),
    );
    if (response.code !== 3000) throw creatorError(response);

    const { error, status, teamID, teamName } = responseBody(response.result);
    if (typeof error === "string")
      throw creatorError({
        code: error,
        message: "Cannot resolve your staff team.",
      });
    if (status === "no_staff") return null;
    if (
      typeof teamID !== "string" ||
      !/^[1-9]\d*$/.test(teamID) ||
      typeof teamName !== "string" ||
      !teamName.trim()
    )
      throw new DataError(
        "The Zoho get_team API must return teamID as text and a non-empty teamName.",
      );
    return classifyTeam(teamID, teamName);
  };

  const context = await getTeam(login);
  if (context || !login.includes("@") || !api.getRecords) return context;

  // The SDK can give us an email while get_team matches Staff.User_name.
  // Use the signed-in report and verify the full address before using its username.
  const staff = await creatorRequest(
    api.getRecords({
      app_name: "sungrowauservice",
      report_name: "Staff_List",
      criteria: `Email == ${JSON.stringify(login)}`,
      field_config: "custom",
      fields: "Email,User_name",
      max_records: 200,
    }),
  );
  if ([3100, 9280].includes(staff.code)) return null;
  assertSuccess(staff);
  if (Array.isArray(staff.data) && staff.data.length === 0) return null;
  const [record] = Array.isArray(staff.data) ? staff.data : [];
  const username =
    typeof record?.User_name === "string" ? record.User_name.trim() : "";
  if (
    !Array.isArray(staff.data) ||
    staff.data.length !== 1 ||
    staff.more_records ||
    staff.record_cursor ||
    typeof record?.Email !== "string" ||
    record.Email.toLowerCase() !== login.toLowerCase() ||
    !username ||
    username === "Public"
  )
    throw new DataError(
      "Your Zoho login could not be matched to exactly one Staff username.",
    );
  return username === login ? null : getTeam(username);
}
