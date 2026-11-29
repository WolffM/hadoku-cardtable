## Fixed

- A game could die mid-turn and come back at the start of the turn, losing everything that had happened in it — the stack, triggers and anything lasting until end of turn. Two games went that way on 2026-11-29 (@thyeggman). The engine's own look-ahead, run while the board was being redrawn, was corrupting the list of pending board changes; that list is now safe against it, and a game that still meets it says so in the log instead of dying.
