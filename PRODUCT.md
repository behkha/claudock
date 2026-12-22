# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary (confirmed 22 Dec 2026): someone who runs several Claude Code sessions a day and keeps Claudock open or in the menu bar to see which session waits for them, how much of each limit is left and what today has cost in tokens. When a screen has to choose, this person comes first.

Second: the same person, less often, managing what Claude Code reads from its config folder: settings, rules, hooks, permissions, skills, agents, commands, plugins, mods, MCP servers, memory, plans, history, storage and backups.

## Product Purpose

An unofficial desktop manager for the Claude Code config folder (`~/.claude`). It shows what is running and what is in the folder, and changes it safely.

## Capabilities and Constraints

- Electron, React, plain CSS with custom properties. macOS first; Windows and Linux builds exist. Window 1280×820 by default, 960×640 at the smallest. A 320 px menu bar popover.
- 22 screens in five groups (Home, Configure, Extend, Your data, Maintain), a command palette on ⌘K, profiles in the title bar.
- Every write to the config folder goes through `src/main/safeWrite.ts`: a snapshot first, then an atomic write; deletes go to the Trash.
- Development and screenshots run on a synthetic fixture, never on the real `~/.claude`.
- Terminal sessions report live limits; sessions in the Claude desktop app do not.
- Light and dark, following the system with an override.

## Brand Commitments

- The name Claudock and its icon.
- Clay `#D97757` as the only accent.
- Unofficial: never presented as an Anthropic product.

## Evidence on Hand

- Screens on fixture data: `npm run shot`. Approved designs and contracts: `.agents/*/`.
- No testimonials or user numbers. Do not invent any.

## Product Principles

- Live state before configuration.
- Show the real files, names and numbers; estimates carry ≈.
- Nothing is changed without a way back.
- A screen explains itself by its layout, not by helper text.

## Accessibility & Inclusion

Text at least 4.5:1 on what it sits on, a visible focus ring, full keyboard use, targets of 32 px or more, reduced motion respected. Checked with `npm run shot -- --audit`.
