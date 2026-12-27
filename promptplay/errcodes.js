/**
 * Machine-readable failure codes shared by the Worker, the sandbox and the Studio page.
 *
 * A build failure used to be a bare string ("replay: Cannot read properties of null (reading
 * 'slice')") that told neither the model nor the user what went wrong. Every failure now carries
 * one of these codes: the 422/503 body returns it as `code`, the attempt trace records it, the
 * sandbox reports it per failure, and the page shows/logs it.
 *
 * UMD; depends on nothing.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayErrorCodes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CODES = {
    MODEL_TRUNCATED: "model_output_truncated",
    MODEL_UNAVAILABLE: "model_unavailable",
    SANDBOX_UNAVAILABLE: "sandbox_unavailable",
    CONTRACT_MISSING_FUNCTION: "contract_missing_function",
    CONTRACT_INVALID: "contract_invalid",
    REPLAY_FAILED: "replay_failed",
    SUMMARY_FAILED: "summary_failed",
    MOUNT_SMOKE_FAILED: "mount_smoke_failed",
    ENGINE_NOT_DETERMINISTIC: "engine_not_deterministic",
    REVIEW_BLOCKED: "review_blocked",
    SOURCE_TOO_LARGE: "source_too_large",
    ENGINE_IMPORT_FAILED: "engine_import_failed",
    UNKNOWN_HOST_ELEMENT: "unknown_host_element",
    UI_GRID_MISSING: "ui_grid_missing",
    UI_DIFFICULTY_MISSING: "ui_difficulty_missing",
    UI_DIFFICULTY_NOT_TOP: "ui_difficulty_not_on_top",
    UI_PAD_MISSING: "ui_pad_missing",
    UI_POPOVER_VISIBLE: "ui_popover_visible_initially",
    CONVENTION_GROUP_BORDER_MISSING: "convention_group_border_missing",
    CONVENTION_GROUP_SHADE_MISSING: "convention_group_shade_missing",
    UI_CELL_INTERACTION_FAILED: "ui_cell_interaction_failed",
    UI_SCORE_MISSING: "ui_score_missing",
    UI_SHELL_MISSING: "ui_shell_missing",
    RESTART_NOT_RESETTING: "restart_not_resetting",
    LOOP_NOT_REARMED: "loop_not_rearmed",
    SANDBOX_INTERNAL: "sandbox_internal_error",
    RESTATEMENT_UNREADABLE: "restatement_unreadable",
    PLAN_UNREADABLE: "plan_unreadable",
  };
  return { CODES, ALL: Object.values(CODES) };
});
