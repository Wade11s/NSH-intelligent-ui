# Lab Design Notes

## Tokens

All built-in components and primitives consume NSH semantic theme tokens only; no raw hex/RGBA or palette classes.
Theme overrides follow the host's `nsh.json` `theme` and `setThemeOverrides`.

## Motion inventory

Populated during IU-023 (Design/a11y/motion QA). Each state change names its NSH motion tool and tokens, and is verified in the running app with reduced-motion fallback.
