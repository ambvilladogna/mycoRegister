/**
 * Export all configs from a single point
 */
const express = require('./express');
const jwt = require('./jwt');
const cookie = require('./cookie');

module.exports = {
    express,
    jwt,
    cookie
};