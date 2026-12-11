import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const { PUBLIC_KEY } = loadEnv(mode, process.cwd(), "PUBLIC_KEY");

  return {
    base: "./",
    build: { target: "es2022" },
    // The Zoho public key is the only value from this file needed by the widget.
    define: {
      "import.meta.env.VITE_ZOHO_GET_TEAM_PUBLIC_KEY": JSON.stringify(
        PUBLIC_KEY?.trim() ?? "",
      ),
    },
  };
});
