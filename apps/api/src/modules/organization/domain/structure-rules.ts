import { Errors } from '../../../platform/http';

/** BR-09: structural invariants checked before deactivation. */
export const StructureRules = {
  assertCanDeactivateHospital(activeHospitals: number, activeBranchesInHospital: number): void {
    if (activeHospitals <= 1)
      throw Errors.invalidTransition('The last active hospital cannot be deactivated.');
    if (activeBranchesInHospital > 0)
      throw Errors.invalidTransition('Deactivate the hospital’s active branches first.');
  },
  assertCanDeactivateBranch(activeBranches: number): void {
    if (activeBranches <= 1) throw Errors.invalidTransition('The last active branch cannot be deactivated.');
  },
  /** BR-08 */
  assertCanActivateBranch(hospitalActive: boolean): void {
    if (!hospitalActive)
      throw Errors.invalidTransition('Activate the hospital before activating its branch.');
  },
};
