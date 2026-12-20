import { ApiError } from '../utils/ApiError.js';

const requestParts = ['body', 'params', 'query'];

export function validate(validators) {
  return function validateRequest(request, response, next) {
    const details = [];

    for (const part of requestParts) {
      const validator = validators[part];
      if (validator) {
        const issues = validator(request[part]);
        if (Array.isArray(issues)) {
          details.push(...issues.map((issue) => ({ part, ...issue })));
        }
      }
    }

    if (details.length > 0) {
      return next(new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed', details));
    }

    return next();
  };
}
