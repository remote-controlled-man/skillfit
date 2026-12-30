// Installed only in offline tests and their Node children. API tests inject
// their own transport. The MCP fixture is the sole real HTTP listener.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/mcp"
  )
    throw new Error("Offline tests require a fake HTTP transport");
  return originalFetch(input, { ...init, redirect: "error" });
};
