# Decisions: what you asked for

The behaviours you asked for, and the things you said must not happen. Each entry has the date you asked.
When a later request changed an earlier one, only the latest version is kept, and the line says what it replaced.

**For Claude:**
- Read this file before changing Tracer.
- A change must not break or undo an entry here unless you ask for it in that conversation.
- If a new request conflicts with an entry, ask before going ahead.
- Add every new request here in the same change, and update or replace the entries it changes.

README.md says what Tracer does. ARCHITECTURE.md says how it works. This file says what must stay true.

## Working rules
- Ask questions before implementing when something is unclear. (2026-12-05, repeated often)
- Don't change anything that wasn't asked for. (2026-12-05, 2026-12-07)
- Show more useful information and less of what isn't useful. (2026-12-08)
- Keep README.md and ARCHITECTURE.md up to date with every change. (2026-12-08)

## Keyboard: Right Shift shortcuts
- Right Shift + `'` opens / closes the debugger (values). (2026-12-09)
- Right Shift + `[` shows / hides the request list. Right Shift + `]` opens / closes the code viewer. (2026-12-09, replaced the first mapping)
- Right Shift + `,` opens / closes the Claude panel. It opens on the **This line** tab for the current line: the step's line in debug mode, the ghost's line in ghost mode. It also sends context about the surrounding code. (2026-12-09, 2026-12-10)
- Right Shift + `.` opens / closes the SQL panel. (2026-12-09)
- Right Shift + `\` turns full screen on / off. (2026-12-09)
- Right Shift + `;` turns the indent lines on / off. (2026-12-10)
- The "play from endpoint" shortcut was removed on purpose. (2026-12-09)
- **Right Shift + `/`** chooses which panel Shift + arrows scroll, cycling through open panels only. (2026-12-09)
  - On the code viewer, the outline covers the whole code viewer, not just the top stack. (2026-12-09)
  - Each time it **first outlines the panel you are on now**, so you know where you are, and only then moves to the next one. It must not jump to the next panel straight away. (2026-12-10)
- Right Shift + `1`–`5` picks a panel to scroll: walkthrough, code, debugger, Claude, SQL.
- Every Right Shift shortcut works in every text box instead of typing the character. Left Shift still types it, for example `?`. (2026-12-10)
- The shortcuts card:
  - pops up while Right Shift is held, after 0.25 s; (2026-12-09)
  - doesn't pop up if a shortcut was pressed first, and hides once a shortcut is used or Shift + arrows are pressed; (2026-12-09)
  - is see-through; (2026-12-09)
  - lists the Ctrl + ↑ / ↓ and Shift + arrow keys; (2026-12-09)
  - shows the ghost mode keys while ghost mode is on. (2026-12-09)

## Keyboard: moving and scrolling
- Shift + arrows scroll the chosen panel (the code viewer at first). (2026-12-09)
  - Letting go of Shift puts the panel back where it started.
  - Pressing Ctrl after scrolling keeps the new position, each time.
- Shift + arrows also work from the Claude text box. (2026-12-10)
- Double tap Shift goes back to the current line in the code viewer, whatever you did to get away from it. (2026-12-09)
- Plain ↑ / ↓ move the debug or ghost line, even while the Claude panel is open. (2026-12-10)
- Ctrl + ↑ / ↓ step over function calls and skip loops. (2026-12-08, 2026-12-09)
- Walkthrough keys (2026-12-08):
  - Space plays / pauses, and holding it speeds up 1.5×.
  - Left Shift + `<` / `>` change the speed by 0.25.
  - ↑ / ↓ pause and move one line.

## Ghost mode
- Ctrl + Shift turns it on / off. The ghost walks every line, not just the lines that ran, starting at the current line, in a maroon / red / brown colour. It doesn't go into functions by itself. (2026-12-09)
- Ctrl + `,` / `.` go into / come out of a function (swapped from the first mapping). Ctrl + ← / → choose between calls on the line. (2026-12-10)
- Ghost mode works on the stack layer where it was started, and must not remove the stack. (2026-12-09)
- Ctrl + ↑ / ↓ must not move the original debugger line. (2026-12-09)
- Ctrl (tap) moves through the names on the line, highlighting their uses. Ctrl + ↑ / ↓ then jump the ghost to the previous / next use. (2026-12-10)
  - Moving to a new line clears the highlighted name.
- Double tap Shift goes back through the **jumps only**, as a stack, one press per jump until the starting point. Stepping into a function and back must not lose that history. (2026-12-10)
- A ghost icon sits next to the file explorer icon. It isn't clickable, doesn't wiggle, and doesn't make the top bar taller. The toast says only "Ghost on / off". (2026-12-09, 2026-12-10)
- The debugger panel shows a big ghost image with no text. (2026-12-10)
- There's no red line on the top / right edges. (2026-12-09)
- The right-side gradient gets brighter and flows from bottom to top in a loop, easing smoothly when ghost mode turns on and off. (2026-12-10)
- Ghost mode, its line and its jump history persist on refresh. (2026-12-10)

## Code viewer
- Calls stack as new viewers on top of the old one, wide enough to show the previous viewer's line numbers. (2026-12-08)
  - The older viewer must not refresh, scroll or jitter.
  - The buttons stay on the original viewer.
  - Each stack has its own file path bar, and the 3rd and later stacks open below the 2nd, not on top of it.
  - Only the top stack is see-through (95%); the others are 100%.
  - Opening a stack animates smoothly, with a loader if it's slow, and the next jump is preloaded.
- Each stack's file path bar has its own gradient, from 10 colours that contrast with white text, repeating after 10. (2026-12-09)
- Coming back out of a function stops first on the line that called it. (2026-12-08)
- Lines that go into or out of a function get round arrows, which point the right way. The code that causes the jump is highlighted. (2026-12-08, 2026-12-09)
- The line numbers stay put when scrolling sideways. The step numbers scroll away with the code. (2026-12-09)
- The step numbers also show on the top bar, with the current one highlighted. (2026-12-08)
- The top bar has icons only (stack calls, comments, auto SQL, auto open…), with names on hover. (2026-12-07, 2026-12-08)
- The horizontal scrollbar is very thin. (2026-12-10)
- Ghost comments sit on their own lines, without line numbers, and never change the code. There's a comment icon and a Claude icon at the end of each line, but not on empty lines. Shift + C comments on the current line. (2026-12-08, 2026-12-09, 2026-12-10)
- Ghost argument names on calls, like IntelliJ: `func(name: value)`. (2026-12-09)
- Blame (who last changed the line) shows on a ghost line above the current line. It has its own icon and can be toggled. Moving between lines must not make the lines above jitter. (2026-12-10)
- The indent lines are like Reddit comment threads. They're off at first and remembered, and the blocks around your line are brighter. (2026-12-10)
- Selecting a word highlights the same word elsewhere. (2026-12-07)
- Ctrl + click goes into calls and into names such as `Platforms.CUSTOMERAPP`. (2026-12-07)

## Debugger (values panel)
- It floats over the code as see-through glass in the same colour as the shortcuts card, now 85% opaque. (2026-12-09, 2026-12-10)
  - The text on it is solid.
  - The glass ends at the content height plus 25%, then fades out.
  - There's a left fade with no blur, no line on its left edge and no divider lines inside it.
- Values are never shortened with `…`; show everything. (2026-12-09)
- Values are always loaded, so opening the panel shows the current line straight away. (2026-12-09)
- Every value is open by default, at every level, including older values and the "other variables" list. You can still fold them by hand. (2026-12-10)
- The "other variables" list is open at first, and stays open or closed as you step until you change it. (2026-12-09, 2026-12-10)

## Walkthrough and play
- The walkthrough and the code viewer move one code line at a time, in sync with each other. Play must not jump back and forth. (2026-12-08)
- The play bar stays pinned below the tabs (and doesn't cover them), at full width. The cards use the extra width. ↑ / ↓ scroll only the content under the bar and never unpin it. (2026-12-08, 2026-12-09)
- The countdown doesn't cover the line's text. (2026-12-08)
- Play from start, Play from endpoint, ▶ on each line, Autoplay toggle, Auto-open toggle. (2026-12-08)
- Opening the code viewer from a line keeps that line in place and flashes it. (2026-12-07)

## Layout and look
- Separate rounded boxes on a black background, IntelliJ style, with gradients glowing through the gaps. (2026-12-07)
  - Emerald glow at the top left.
  - Ember, violet and pink glows on the right, at 75%.
- The request list and the top bar are see-through and can be collapsed. Their open / close buttons are small and sit at the screen edges. (2026-12-07, 2026-12-08)
- Refreshing the page restores everything: open panels, the walkthrough line and the code line. (2026-12-09)
- The Run all AI button has waves that rise and speed up while running, then settle within about 1 s. It doesn't glow, and it shows when AI has already run. (2026-12-08)

## Claude panel
- Ctrl + Enter or the Ask button sends; Enter doesn't. (2026-12-07)
- On **Whole request** you pick what to send, and can preview each item. (2026-12-07)
- Questions route themselves: a quick answer first, then a read-only project search only when needed. Secret files are blocked. (2026-12-10)
