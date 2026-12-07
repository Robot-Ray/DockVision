-- Apply separately after 005. No run input or acknowledgement is discarded.
BEGIN;

ALTER TABLE execution_commands DROP CONSTRAINT execution_commands_state_check;
ALTER TABLE execution_commands DROP CONSTRAINT execution_commands_check;
ALTER TABLE execution_commands ADD COLUMN terminal_summary JSONB;
ALTER TABLE execution_commands ADD COLUMN completed_at TIMESTAMPTZ;
ALTER TABLE execution_commands ADD CONSTRAINT execution_commands_state_check
  CHECK (state IN ('queued', 'delivered', 'admitted', 'rejected', 'indeterminate', 'expired', 'finished'));
ALTER TABLE execution_commands ADD CONSTRAINT execution_commands_receipt_check
  CHECK ((state IN ('admitted', 'rejected', 'indeterminate', 'finished')) = (receipt IS NOT NULL));
ALTER TABLE execution_commands ADD CONSTRAINT execution_commands_completion_check
  CHECK ((state = 'finished') = (terminal_summary IS NOT NULL AND completed_at IS NOT NULL)
    AND ((terminal_summary IS NULL) = (completed_at IS NULL)));

COMMIT;