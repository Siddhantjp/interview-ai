'use strict';

/**
 * Zod request validation. Replaces the validated part of the request with the
 * parsed (coerced, stripped) value so handlers only ever see clean input.
 *
 *   router.post('/x', validate({ body: schema }), handler)
 */
function validate(schemas) {
  return (req, _res, next) => {
    try {
      for (const part of ['params', 'query', 'body']) {
        if (schemas[part]) {
          const parsed = schemas[part].parse(req[part] ?? {});
          if (part === 'query') {
            // req.query is a getter in newer Express — shadow it instead of assigning.
            Object.defineProperty(req, 'query', { value: parsed, writable: true });
          } else {
            req[part] = parsed;
          }
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = { validate };
