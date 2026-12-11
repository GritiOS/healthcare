import { z } from 'zod';

/**
 * Plain-language validation messages, used by the API and the web apps so users see the same wording
 * wherever a rule fails. Schema-specific messages (set on the schema) take precedence.
 */
export const friendlyErrors: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined || issue.input === null || issue.input === ''
        ? 'This field is required.'
        : 'This value is not valid.';
    case 'too_small':
      if (issue.origin === 'string')
        return Number(issue.minimum) <= 1
          ? 'This field is required.'
          : `Enter at least ${issue.minimum} characters.`;
      if (issue.origin === 'array') return `Choose at least ${issue.minimum}.`;
      return `Must be at least ${issue.minimum}.`;
    case 'too_big':
      if (issue.origin === 'string') return `Use at most ${issue.maximum} characters.`;
      if (issue.origin === 'array') return `Choose at most ${issue.maximum}.`;
      return `Must be at most ${issue.maximum}.`;
    case 'invalid_format':
      if (issue.format === 'email') return 'Enter a valid email address.';
      if (issue.format === 'uuid') return 'Choose a valid option.';
      if (issue.format === 'url') return 'Enter a valid web address (https://…).';
      return 'This value is not in the expected format.';
    case 'invalid_value':
      return 'Choose one of the listed options.';
    case 'unrecognized_keys':
      return `Unexpected field${issue.keys.length > 1 ? 's' : ''}: ${issue.keys.join(', ')}.`;
    default:
      return undefined;
  }
};

/** Installs the friendly messages globally (call once at application start). */
export const installFriendlyErrors = (): void => {
  z.config({ customError: friendlyErrors });
};
