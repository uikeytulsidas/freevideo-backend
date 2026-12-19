function notFoundHandler(_req, res) {
  res.status(404).json({ success: false, message: 'Route not found.' });
}

function errorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  const status = [400, 413, 415].includes(error.status) ? error.status : 500;
  res.status(status).json({ success: false, message: status === 500 ? 'Request failed.' : 'Invalid request.' });
}

module.exports = { notFoundHandler, errorHandler };
