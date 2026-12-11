import { useEffect, useState } from "react";

/** Ignore late responses after a different country is chosen. Never reuse another country's choices. */
export function useCountryStates(
  country: string,
  load: (id: string) => Promise<string[]>,
  refreshVersion = 0,
): { country: string; choices: string[]; error: string; loading: boolean } {
  const [result, setResult] = useState<{
    country: string;
    refreshVersion: number;
    choices: string[];
    error: string;
  }>({ country: "", refreshVersion: 0, choices: [], error: "" });
  useEffect(() => {
    let canceled = false;
    if (!country) {
      setResult({ country, refreshVersion, choices: [], error: "" });
      return;
    }
    load(country)
      .then((choices) => {
        if (!canceled) setResult({ country, refreshVersion, choices, error: "" });
      })
      .catch((error) => {
        if (!canceled)
          setResult({
            country,
            refreshVersion,
            choices: [],
            error:
              error instanceof Error ? error.message : "Cannot load states.",
          });
      });
    return () => {
      canceled = true;
    };
  }, [country, load, refreshVersion]);
  return result.country === country && result.refreshVersion === refreshVersion
    ? { ...result, loading: false }
    : { country, choices: [], error: "", loading: !!country };
}
