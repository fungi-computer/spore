import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { BoxRenderable } from "@opentui/core";
import { MAX_APPROVAL_DENIAL_NOTE_LENGTH } from "@fungi.computer/approvals";
import {
  createParakeetInteractions,
  useApprovalAwaiting,
} from "@fungi.computer/parakeet/headless";
import type { McpApprovalSource } from "../src/button/mcp-approval-source.js";
import { ApprovalBox } from "../src/button/approval-box.js";
import {
  giveKeys,
  noKeyPanels,
  settleKeys,
  type HeldKeys,
  type KeyOwner,
} from "../src/panes/conversation/key-owner.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";

/** What the conversation does with approvals: queue them, card above the message. */
export function ApprovalComposer({
  source,
  width,
  height,
}: Readonly<{
  source: McpApprovalSource | undefined;
  width: number;
  height: number;
}>) {
  const { colors } = useTerminalTheme("mocha");
  const store = useMemo(() => createParakeetInteractions(), []);
  const [held, setHeld] = useState<HeldKeys>({
    owner: "message",
    panels: noKeyPanels,
  });
  const take = (to: KeyOwner) => {
    setHeld((now) => giveKeys(now, to));
  };
  const [draft, setDraft] = useState("");
  const [toast, setToast] = useState("");
  const message = useRef<BoxRenderable>(null);
  const escape = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () =>
      store.subscribeToasts((next) => {
        setToast(next.message);
      }),
    [store],
  );
  useApprovalAwaiting({
    source,
    store,
    home: "/home/fixture",
    width: width - 4,
    noteLimit: MAX_APPROVAL_DENIAL_NOTE_LENGTH,
    onFailure: () => undefined,
  });
  const { approvals } = useSyncExternalStore(store.subscribe, store.snapshot);
  const card = approvals.current;
  const keys = settleKeys(held, {
    ...noKeyPanels,
    approvals: approvals.cards.map(({ key }) => key),
    approval: card?.key,
  });
  if (keys !== held) setHeld(keys);
  const carded = keys.owner === "approval";
  useEffect(() => {
    if (!carded) message.current?.focus();
  }, [carded]);
  return (
    <box flexDirection="column">
      {card === undefined ? null : (
        <ApprovalBox
          key={card.key}
          card={card}
          position={approvals.position}
          total={approvals.cards.length}
          colors={colors}
          surface={colors.surface}
          width={width - 2}
          rows={height}
          hasKeys={carded}
          paused={false}
          onMove={store.approvals.move}
          onTake={() => {
            take("approval");
          }}
          onLeave={() => {
            take("message");
          }}
          onType={(event) => {
            take("message");
            message.current?.focus();
            setDraft((held) => held + event.sequence);
          }}
          escapeRef={escape}
        />
      )}
      <box
        ref={message}
        focusable
        onKeyDown={(event) => {
          if (event.name === "tab" && event.shift) take("approval");
          else if (event.name.length === 1 || event.name === "space")
            setDraft((held) => held + event.sequence);
        }}
      >
        <text wrapMode="word">
          {draft === "" ? "Ask anything…" : `draft: ${draft}`}
        </text>
        <text wrapMode="word">{toast}</text>
      </box>
    </box>
  );
}
