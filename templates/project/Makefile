# Cross-platform Makefile (PowerShell on Windows, sh on macOS/Linux)
ifeq ($(OS),Windows_NT)
  SHELL := powershell.exe
  .SHELLFLAGS := -NoProfile -NonInteractive -Command
endif

.PHONY: verify-fast verify

verify-fast:
	@echo Running fast verification...
	npm test

verify: verify-fast
	@echo Running full verification...
