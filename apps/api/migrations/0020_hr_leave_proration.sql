-- Phase 15D fixes (PHASE_15D_REVIEW.md Q-3, approved by the product owner 2026-12-18): a leave type may prorate
-- its yearly allowance by whole months for the year an employee joins or leaves.
ALTER TABLE app.leave_types ADD COLUMN prorated boolean NOT NULL DEFAULT false;
