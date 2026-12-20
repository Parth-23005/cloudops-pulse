import { ApiError } from '../utils/ApiError.js';

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  let apiError = error;
  if (error?.name === 'ValidationError' || error?.name === 'CastError') {
    apiError = new ApiError(400, 'INVALID_DATA', 'The submitted data is invalid');
  } else if (error?.type === 'entity.parse.failed') {
    apiError = new ApiError(400, 'MALFORMED_JSON', 'The request body is not valid JSON');
  } else if (error?.type === 'entity.too.large') {
    apiError = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'The request body exceeds the allowed size');
  } else if (error?.code === 11000) {
    apiError = new ApiError(409, 'DUPLICATE_RESOURCE', 'A resource with that value already exists');
  } else if (!(error instanceof ApiError)) {
    console.error('Unhandled API error', error);
    apiError = new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }

  const body = {
    error: {
      code: apiError.code,
      message: apiError.message,
    },
  };
  if (apiError.details !== undefined) {
    body.error.details = apiError.details;
  }

  return response.status(apiError.status).json(body);
}
