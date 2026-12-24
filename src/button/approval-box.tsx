import type {
  BoxRenderable,
  KeyEvent,
  ScrollBoxRenderable,
} from "@opentui/core";
import type {
  ApprovalCardController,
  ApprovalEntry,
  KeyHint,
} from "@fungi.computer/parakeet/headless";
import { stringWidth } from "bun";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Field } from "./field.js";
import { HintRow } from "./hint-row.js";
import type { TuiPresentation } from "./presentation.js";

/** Every button the card can have; the order is the one the arrows follow. */
type ButtonId =
  | "previous"
  | "next"
  | "show-all"
  | "details"
  | "rule"
  | "deny"
  | "main"
  | "back"
  | "confirm";
type ApprovalButton = Readonly<{
  id: ButtonId;
  label: string;
  /** The key that presses it. */
  number?: string;
  press: () => void;
}>;

const isEnter = (event: KeyEvent) =>
  event.name === "return" ||
  event.name === "kpenter" ||
  event.name === "linefeed" ||
  event.name === "enter";
/** A press that writes something. */
export const isPrintableKey = (event: KeyEvent) =>
  event.sequence.length > 0 && !/[\p{Cc}]/u.test(event.sequence);

/**
 * One request to approve, above the message box. A click only moves the focus;
 * Enter presses the focused button and a number its own, and only the Approve
 * button approves.
 */
export function ApprovalBox({
  card,
  position,
  total,
  colors,
  surface,
  width,
  rows,
  hasKeys,
  paused,
  onMove,
  onTake,
  onLeave,
  onType,
  escapeRef,
}: Readonly<{
  card: ApprovalCardController;
  position: number;
  total: number;
  colors: TuiPresentation["colors"];
  surface: TuiPresentation["colors"]["background"];
  /** Cells the box spans. */
  width: number;
  /** Terminal rows, to cap the box. */
  rows: number;
  /** The card has the keys. */
  hasKeys: boolean;
  /** Nobody gets a key: a dialog is open, or the pane has no focus. */
  paused: boolean;
  /** Put the next or the previous request on the card. */
  onMove: (delta: 1 | -1) => void;
  /** A click asks for the keys. */
  onTake: () => void;
  /** Give the keys back to the message. */
  onLeave: (back: boolean) => void;
  /** A letter typed on the card belongs to the message. */
  onType: (event: KeyEvent) => void;
  /** Esc can reach the terminal's cancel binding first; the frame returns it here. */
  escapeRef: { current: (() => void) | undefined };
}>) {
  const view = useSyncExternalStore(card.subscribe, card.snapshot);
  const { copy, state } = view;
  const { dispatch } = card;
  const box = useRef<BoxRenderable>(null);
  const scroll = useRef<ScrollBoxRenderable>(null);
  const active = hasKeys && !paused;
  const inner = Math.max(1, width - 2);
  const lineWidth = Math.max(1, inner - 2);
  const typing = state.step === "why-not";
  const [focus, setFocus] = useState<ButtonId>("deny");
  // A press meant for a dialog or another pane must not land here.
  useEffect(() => {
    if (!paused) dispatch({ type: "appear" });
  }, [dispatch, paused]);
  useEffect(() => {
    card.resize(lineWidth);
  }, [card, lineWidth]);
  // Whoever comes to the card lands on Deny, and on Back in the second step.
  useEffect(() => {
    if (!hasKeys) setFocus("deny");
  }, [hasKeys]);
  useEffect(() => {
    if (active && !typing) box.current?.focus();
  }, [active, typing]);

  const rule = state.step === "rule" ? copy.rule : undefined;
  const asking = state.step === "review" || state.step === "sending";
  const back = {
    id: "back",
    label: "Back",
    press: () => {
      dispatch({ type: "back" });
    },
  } as const;
  const deny = {
    id: "deny",
    label: "Deny",
    press: () => {
      dispatch({ type: "deny" });
    },
  } as const;
  const top: ApprovalButton[] =
    total < 2 || state.step === "over"
      ? []
      : [
          {
            id: "previous",
            label: "‹",
            press: () => {
              onMove(-1);
            },
          },
          {
            id: "next",
            label: "›",
            press: () => {
              onMove(1);
            },
          },
        ];
  const quiet: ApprovalButton[] = asking
    ? [
        {
          id: "details",
          label: state.details ? "Hide details" : "Details",
          press: () => {
            dispatch({ type: "details" });
          },
        },
      ]
    : [];
  if (asking && view.hiddenLines !== undefined)
    quiet.unshift({
      id: "show-all",
      label: "Show all",
      press: () => {
        dispatch({ type: "show-all" });
        setFocus("main");
      },
    });
  if (asking && state.details && !state.ruleOn && copy.rule !== undefined)
    quiet.push({
      id: "rule",
      label: copy.rule.label,
      press: () => {
        dispatch({ type: "rule" });
        setFocus("back");
      },
    });
  const main: ApprovalButton[] = [];
  // A step keeps Deny where it was, so a double press stays on it.
  if (rule !== undefined)
    main.push(
      { ...back, number: "1" },
      {
        id: "confirm",
        label: rule.confirm,
        number: "2",
        press: () => {
          dispatch({ type: "confirm-rule" });
        },
      },
    );
  else if (typing) main.push(back, deny);
  else if (asking) {
    if (copy.unshowable === undefined)
      main.push({
        id: "main",
        label: state.step === "sending" ? "Sending…" : "Approve once",
        number: "1",
        press: () => {
          dispatch({ type: "approve" });
        },
      });
    main.push({ ...deny, number: "2" });
  }
  const quietKeys = quiet.map((button, index) => ({
    ...button,
    number: String(index + 3),
  }));
  const buttons = [...top, ...main, ...quietKeys];
  const at = Math.max(
    0,
    buttons.findIndex(({ id }) => id === focus),
  );
  const focused = buttons[at] ?? main[0];

  const scrolls = rule === undefined && (state.whole || state.details);

  const escape = () => {
    if (typing || rule !== undefined) {
      dispatch({ type: "back" });
      setFocus("deny");
    } else onLeave(false);
  };
  useEffect(() => {
    if (!hasKeys) return undefined;
    escapeRef.current = escape;
    return () => {
      escapeRef.current = undefined;
    };
  });
  const keyDown = (event: KeyEvent) => {
    if (!active) return;
    // A chord is never the card's: it neither approves nor types.
    if (event.ctrl || event.meta || event.option || event.super || event.hyper)
      return;
    const { name } = event;
    if (name === "escape" || name === "tab") {
      event.preventDefault();
      if (name === "escape") escape();
      else onLeave(event.shift);
    } else if (typing) {
      // Still the 2 that opened this step.
      if (event.repeated && state.note === "") event.preventDefault();
    } else if (/^[1-9]$/u.test(event.sequence)) {
      event.preventDefault();
      // A held key counts once.
      if (!event.repeated)
        buttons.find(({ number }) => number === event.sequence)?.press();
    } else if (
      /^(?:left|right|j|k)$/u.test(name) ||
      (!scrolls && (name === "up" || name === "down"))
    ) {
      event.preventDefault();
      const before = name === "left" || name === "k" || name === "up";
      const next = buttons[at + (before ? -1 : 1)];
      if (next !== undefined) setFocus(next.id);
    } else if (isEnter(event)) {
      event.preventDefault();
      // A held key counts once.
      if (!event.repeated) focused?.press();
    } else if (/^(?:up|down|pageup|pagedown)$/u.test(name)) {
      event.preventDefault();
      scroll.current?.scrollBy(
        name.endsWith("up") ? -1 : 1,
        name.startsWith("page") ? "viewport" : "step",
      );
    } else if (name === "space") event.preventDefault();
    else if (isPrintableKey(event)) {
      event.preventDefault();
      onType(event);
    }
  };
  const key = (button: ApprovalButton, plain = false) => {
    const lit = active && !typing && button.id === focused?.id;
    const caption =
      button.number === undefined
        ? button.label
        : `${button.number} ${button.label}`;
    return (
      <text
        key={button.id}
        flexShrink={0}
        wrapMode="none"
        fg={lit ? colors.selectionForeground : colors.foreground}
        bg={lit ? colors.selection : plain ? surface : colors.background}
        attributes={lit ? 1 : 0}
        onMouseDown={() => {
          // A click only points: the press is Enter's.
          setFocus(button.id);
          onTake();
        }}
      >
        {plain ? ` ${caption} ` : `  ${caption}  `}
      </text>
    );
  };
  const labelled = (entries: readonly ApprovalEntry[]) => {
    const cells = Math.min(
      24,
      Math.max(0, ...entries.map(({ label }) => stringWidth(label))) + 2,
    );
    return entries.map(({ label, value }, index) => (
      <box key={index} flexDirection="row" flexShrink={0}>
        <text
          width={cells}
          flexShrink={0}
          fg={colors.foreground}
          attributes={2}
          wrapMode="word"
        >
          {label}
        </text>
        <text flexShrink={1} fg={colors.foreground} wrapMode="word">
          {value}
        </text>
      </box>
    ));
  };
  const body = Math.max(3, Math.floor(rows / 2) - 8);
  const clipped = view.hiddenLines !== undefined;
  const lastNumber = String(main.length + (asking ? quiet.length : 0));
  const hints: readonly KeyHint[] = paused
    ? []
    : !hasKeys
      ? [{ keys: "Shift+Tab", label: "answer", priority: 0 }]
      : typing
        ? [
            { keys: "Enter", label: "deny", priority: 0 },
            { keys: "Esc", label: "back", priority: 1 },
          ]
        : [
            { keys: "←→", label: "choose", priority: 1 },
            { keys: `Enter or 1-${lastNumber}`, label: "press", priority: 0 },
            ...(scrolls ? [{ keys: "↑↓", label: "scroll", priority: 3 }] : []),
            {
              keys: "Esc",
              label: rule === undefined ? "message" : "back",
              priority: 2,
            },
          ];
  const contentLines = (
    <box
      flexDirection="column"
      flexShrink={0}
      backgroundColor={colors.background}
      paddingX={1}
    >
      {view.content.map(({ label, value }, index) => (
        <box key={index} flexDirection="column" flexShrink={0}>
          {label === "" ? null : (
            <text fg={colors.foreground} attributes={2} wrapMode="char">
              {label}
            </text>
          )}
          <text fg={colors.foreground} wrapMode="char">
            {value === "" ? " " : value}
          </text>
        </box>
      ))}
      {clipped ? (
        <text fg={colors.foreground} attributes={2}>
          …
        </text>
      ) : null}
    </box>
  );
  return (
    <box
      ref={box}
      flexDirection="column"
      flexShrink={0}
      backgroundColor={surface}
      paddingX={1}
      paddingY={rows < 30 ? 0 : 1}
      marginBottom={rows < 30 ? 0 : 1}
      focusable
      focused={active && !typing}
      onKeyDown={keyDown}
      onMouseDown={onTake}
    >
      <box flexDirection="row" flexShrink={0} justifyContent="space-between">
        <box flexDirection="row" flexShrink={1}>
          <text flexShrink={0} fg={colors.warning}>
            {"● "}
          </text>
          <text
            flexShrink={1}
            wrapMode="word"
            attributes={1}
            fg={colors.foreground}
          >
            {rule?.title ?? [copy.heading, copy.with].filter(Boolean).join(" ")}
          </text>
        </box>
        {top.length === 0 ? null : (
          <box flexDirection="row" flexShrink={0} marginLeft={2}>
            {top.slice(0, 1).map((button) => key(button, true))}
            <text fg={colors.foreground} attributes={2} wrapMode="none">
              {`${String(position)} of ${String(total)}`}
            </text>
            {top.slice(1).map((button) => key(button, true))}
          </box>
        )}
      </box>
      {state.step === "over" ? (
        <text fg={colors.foreground}>This request ended. Nothing ran.</text>
      ) : rule !== undefined ? (
        <box flexDirection="column" flexShrink={0}>
          {labelled(rule.facts)}
          <text fg={colors.foreground} wrapMode="word">
            {rule.body}
          </text>
          {rule.note === undefined ? null : (
            <text fg={colors.foreground} wrapMode="word">
              {rule.note}
            </text>
          )}
        </box>
      ) : (
        <>
          {copy.unshowable === undefined ? null : (
            <text fg={colors.error} wrapMode="word">
              {copy.unshowable}
            </text>
          )}
          {copy.beginning === undefined ? null : (
            <text fg={colors.foreground} wrapMode="word">
              {copy.beginning}
            </text>
          )}
          {scrolls ? (
            <scrollbox
              ref={scroll}
              height={body}
              flexShrink={0}
              scrollX={false}
              horizontalScrollbarOptions={{ visible: false }}
              scrollbarOptions={{ showArrows: false }}
            >
              {contentLines}
              {state.details ? labelled(copy.details) : null}
            </scrollbox>
          ) : (
            contentLines
          )}
          {copy.summary === undefined ? null : (
            <text fg={colors.foreground} wrapMode="word">
              {copy.summary}
            </text>
          )}
          {state.ruleOn && copy.rule?.active !== undefined ? (
            <text fg={colors.foreground} wrapMode="word">
              {copy.rule.active}
            </text>
          ) : null}
          {labelled(copy.facts)}
          {typing ? (
            <box flexDirection="row" flexShrink={0}>
              <text flexShrink={0} fg={colors.foreground} attributes={2}>
                {"Why not?  "}
              </text>
              <box flexGrow={1}>
                <Field
                  placeholder="Enter sends it, also when empty."
                  value={state.note}
                  maxLength={card.noteLimit}
                  focused={active}
                  onInput={(text) => {
                    dispatch({ type: "note", text });
                  }}
                  onSubmit={() => {
                    dispatch({ type: "deny" });
                  }}
                  onKeyDown={keyDown}
                  colors={colors}
                />
              </box>
            </box>
          ) : null}
        </>
      )}
      <box
        flexDirection="row"
        flexShrink={0}
        flexWrap="wrap"
        justifyContent="space-between"
        marginTop={rows < 30 ? 0 : 1}
      >
        <box flexDirection="row" columnGap={2} flexShrink={0}>
          {main.map((button) => key(button))}
        </box>
        <box flexDirection="row" columnGap={1} flexShrink={0}>
          {quietKeys.map((button) => key(button, true))}
        </box>
      </box>
      <HintRow hints={hints} width={inner} colors={colors} />
    </box>
  );
}
