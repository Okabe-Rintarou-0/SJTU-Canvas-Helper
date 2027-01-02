import { useContext, useMemo } from "react";
import { UNSAFE_LocationContext } from "react-router-dom";

export function useReferenceLocation() {
  const location = useContext(UNSAFE_LocationContext)?.location;
  const search = location?.search ?? "";
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const agentConversationId = location?.state?.agentConversationId as unknown;
  return { params, locationKey: location?.key, pathname: location?.pathname,
    showAgentHistory: location?.state?.showAgentHistory === true,
    focusAgentComposer: location?.state?.focusAgentComposer === true,
    agentConversationId: typeof agentConversationId === "string" && agentConversationId ? agentConversationId : undefined };
}
