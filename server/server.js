const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const config = require('./config');
const { errorMiddleware } = require('./middleware');
const routes = require('./routes');
require('dotenv').config();
// Initialize email transporter
const { initializeEmailTransporter } = require('./utils/email.utils');
const { initDb } = require('./db/userDb');
const log = require('./utils/logger');


// Check for env variables
const envVars = [
  'PORT',
  'NODE_ENV',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'JWT_REFRESH_EXPIRES_IN',
  'JWT_EXPIRES_IN_1H',
  'JWT_EXPIRES_IN_24H',
  'JWT_ISSUER',
  'COUCHDB_USERNAME',
  'COUCHDB_DATABASE',
  'APP_NAME',
  'BASE_URL',
  'EMAIL_USER',
  'EMAIL_PASSWORD'
];
let missingVars = false;
envVars.forEach((el) => {
  if (!process.env[el]) {
    missingVars = true;
    log.error(`"${el}" not present in .env file`);
  }
});
if (missingVars) process.exit(1);



// Initialize express app
const app = express();
const PORT = process.env.PORT || 3000;

// Apply security middleware
app.use(helmet());

app.set('trust proxy', 'loopback');

// Logging middleware early to capture all requests
// Keep emailed verification/reset tokens out of the access log
const redactToken = (value) => value?.replace(/([?&]token=)[^&]*/gi, '$1[redacted]');
morgan.token('url', (req) => redactToken(req.originalUrl || req.url));
morgan.token('referrer', (req) => redactToken(req.headers.referer || req.headers.referrer));
app.use(morgan('[:date[iso]] - :remote-addr  ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"'));

// Parse JSON bodies
app.use(express.json());

// Parse URL-encoded bodies
app.use(express.urlencoded({ extended: true }));

// Parse cookies
app.use(cookieParser());

// Compress responses
app.use(compression());

// Serve static files from the public directory
app.use(express.static(path.join(__dirname, '../public')));

// Register API routes
app.use('/api', routes);

// Serve the PWA for any other route
app.get('*path', (req, res) => {
  res.sendFile(path.join(__dirname, '../public', 'index.html'));
});

// Apply error handling middleware
app.use(errorMiddleware);

log.info('Starting MycoRegister server...');

// init db
initDb();
log.info('Database initialized');

// Email transport
initializeEmailTransporter();
log.info('Email service initialized');


// Start the server
app.listen(PORT, () => {
  log.info(`Server running on port ${PORT}`);
});

module.exports = app;