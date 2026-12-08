import { type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ExternalLinkIcon, XIcon } from "lucide-react";

import { ComposerHandleContext } from "../../composerHandleContext";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Button } from "../ui/button";

/**
 * Embedded live thread viewer for inspecting and chatting with an orchestrator or worker
 * directly inside `/teams` without switching routes or cluttering the sidebar.
 */
export function TeamThreadPane({
  threadRef,
  label,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);

  const openFullThread = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });

  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: openFullThread,
    runShellCommand: openFullThread,
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <span className="truncate text-xs font-medium text-foreground">{label}</span>
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={openFullThread}
            aria-label={gt`Open full thread`}
          >
            <ExternalLinkIcon />
          </Button>
          <Button size="xs" variant="ghost" onClick={onClose} aria-label={gt`Close inspector`}>
            <XIcon />
          </Button>
        </div>
      </div>

      {shell === null ? (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
          {snapshotLoaded ? gt`Thread is no longer available.` : gt`Loading thread…`}
        </div>
      ) : (
        <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={threadRef.environmentId}
                threadId={threadRef.threadId}
                routeKind="server"
                embedded={panel}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </div>
      )}
    </div>
  );
}
