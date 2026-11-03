# DESIGN.md: MoshiMoshi

Status: approved direction for the Android MVP, 2026-11-01.
Source: `figmaPrototipes`.
This file is the design authority. The antislop skills are the filter applied on top.

## 1. Design Read

Reading this as: Android call-screening app for privacy-conscious Spanish-speaking users, in a calm, soft-violet visual language, dial **ENERGY 2 / RHYTHM 1 / MOTION 1**.

- ENERGY 2: present and confident, never loud.
- RHYTHM 1: one predictable structure per screen type, because the user is scanning calls, not browsing a marketing page.
- MOTION 1: press feedback only. No loops, parallax or decorative animation.

## 2. Identity

MoshiMoshi is a quiet protector. It should feel discreet, trustworthy and calm, like a well-made utility, not a security dashboard and not a playful app.

The identity comes from three things:

1. The violet brand mark with the phone glyph.
2. DM Sans and a clear type scale.
3. Soft white cards separated by hairlines on a paper-like canvas.

No mascots, no 3D characters, no decorative orbs, no gradients across surfaces.

## 3. Palette

Core:

- `brand`: `#6452DD`, primary actions, selected states, focus.
- `brand-deep`: `#5B49D1`, pressed states and text on `brand-soft`.
- `brand-soft`: `#EFEDFF`, selected chips and icon wells.

Surfaces:

- `canvas`: `#F8F7FB`, app background.
- `surface`: `#FBFAFF`, auth background.
- `card`: `#FFFFFF`.

Text:

- `ink`: `#171525`, headlines and primary values.
- `body`: `#4A4654`, field labels.
- `secondary`: `#5B6472`, supporting copy.
- `muted`: `#6B667A`, hints and eyebrows. 5.17:1 on canvas.
- `placeholder`: `#6F6A7A`. 5.23:1 on white, 4.90:1 on canvas.

Lines:

- `line`: `#E9E6EE`.
- `line-strong`: `#E2DFE8`.

Functional:

- `danger`: `#B42318`, `danger-soft`: `#FEE4E2`.
- `success`: `#1A7F37`, `success-soft`: `#E7F6EC`.
- `warning`: `#B54708`, `warning-soft`: `#FFF4E5`.
- `status-robocall`: `#7A5AF8`, used only for that badge.

Rules:

- One accent: brand violet. Functional colours appear only where they carry state.
- No second decorative accent. The teal from the prototype is removed.
- All text pairs meet WCAG AA. Disabled controls use `brand-soft` with `body` text (`#5B5568` on `#ECE9FF`, 6:1), never white on a pale violet.

## 4. Typography

Typeface: **DM Sans**, weights 400, 500, 600, 700. Load with `@expo-google-fonts/dm-sans`. The platform font is not the brand voice.

Scale:

- Display: 42/44, weight 600, tracking -0.045em. Auth landing only.
- Auth title: 32/36, weight 600, tracking -0.04em.
- Screen title: 25/30, weight 600, tracking -0.035em.
- Section title: 18/24, weight 600.
- Body: 16/26, weight 400.
- Body small: 15/22, weight 400.
- Label: 13/18, weight 600.
- Caption: 12/18, weight 500.
- Eyebrow: 11/16, weight 600, tracking 0.12em, uppercase, `muted`.
- Button: 15/20, weight 600.

Rules:

- Eyebrows are optional and at most one per screen. They are not repeated on every card or section.
- Never apply `toUpperCase()` to dynamic content or status labels.
- Sentence case for all Spanish copy.
- No em dashes in UI text.

## 5. Spacing and shape

Spacing scale: 4, 8, 12, 16, 20, 24, 32, 40, 48.

Screen horizontal padding: 20. Auth: 24. Section gap: 24 to 32. Minimum tap target: 44.

Radius scale:

- 12: small controls and modal actions.
- 14: icon buttons.
- 16: inputs and text fields.
- 17: primary and secondary buttons.
- 22: list cards and grouped settings.
- 24: profile number panel and sheets.
- 26: large brand mark.
- 28: empty-state container.
- 999: status chips and filters only.

Do not make every element a pill. Radius expresses hierarchy, not decoration.

## 6. Elevation and motion

- Cards, inputs and list rows sit flat. Use a hairline border, not a shadow.
- Elevation is reserved for the brand mark, the primary CTA and the profile number panel. Subtle only.
- Press feedback: scale 0.985 with 160 ms ease.
- No endless animations, no pulse, no floating.
- MOTION 1: if it does not respond to a touch, it does not move.

## 7. Iconography

Set: **Lucide**, stroke 1.75. Sizes: 18 inline, 20 in fields, 22 in headers, 24 in rows, 32 in the large brand mark, 19 in the compact mark.

Mapping:

- Brand and virtual number: `PhoneCall`.
- History: `History`.
- Configuration: `Settings2`.
- Blocked prefixes: `Ban`.
- Lists: `ListChecks`.
- Availability: `Moon`.
- Voicemail: `Mic`.
- Temporary exception: `Hourglass`.
- Back: `ArrowLeft`.
- Show and hide password: `Eye` and `EyeOff`.
- Empty call history: `Clock`.
- Selected check: `Check`.
- Row navigation: `ChevronRight`.
- Add: `Plus`.

No emoji anywhere. The brand mark is a `PhoneCall` glyph on a brand square. A two-stop gradient from `#7B68EC` to `#5B49D1` is allowed on the mark only; the solid `#6452DD` is the fallback when a gradient is unavailable.

## 8. Composition

- One focal point per screen. On the offer screen it is the decision. On lists it is the list. On the profile it is the virtual number. On forms it is the form.
- Auth landing: brand mark, wordmark, headline, one primary and one secondary action. No decorative orbs. If a background accent is used, it is a single soft brand wash behind the mark, with a stated purpose.
- Lists: one card per item, hairline separators, 82 px minimum row for settings.
- Empty states: relevant Lucide icon, the cause in one sentence, the action that fills it. Never a bare "No data".
- Loading and error states are part of every data screen. Errors state what failed and offer a retry.
- Settings hub: five rows, same structure, different labels. No identical feature cards pretending to be content.

## 9. Theme

Light only for the MVP. The paper-like light canvas is the approved identity and no dark palette has been designed. This is a direction decision, not an omission. All colours are semantic tokens, so a dark theme can be added later without rewriting screens.

## 10. Content and states

- Use honest placeholders: "Número pendiente", "Próximamente". Never "TBD".
- Legal links exist only when the destination exists. If there is no Terms or Privacy page yet, do not present them as links.
- Spanish for user-facing copy, English for internal values.
- No fabricated numbers, testimonials or security claims.
- Every action is real. A control that cannot act does not ship.

## 11. Accessibility

- All text pairs meet WCAG AA (4.5:1 normal, 3:1 large).
- Minimum tap target 44.
- Icon-only controls have an `accessibilityLabel`. Back is "Volver".
- Selection is not colour alone: add a `Check` icon or a visible "Seleccionado".
- Modals use `Modal` with `onRequestClose`, `accessibilityViewIsModal` and a visible close action. Android back closes them.
- Focus states are visible: brand border plus a soft brand ring.

## 12. Deviations from figmaPrototipes

Kept: DM Sans, violet palette, Lucide icons, radii, hairline cards, calm tone.

Changed deliberately:

- The two decorative auth orbs are removed: they carried no hierarchy (R-01).
- Emoji are replaced by Lucide icons: the prototype already used Lucide.
- Uppercase tracked labels are reduced to one optional eyebrow per screen (R-06).
- The pale disabled button becomes `brand-soft` with readable `body` text (R-25).
- The prototype's "TBD" placeholders become Spanish, honest labels (R-38).
