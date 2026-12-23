// userManager.js - User document management module
const bcrypt = require('bcryptjs');
const log = require('../utils/logger');

/**
 * Creates a UserManager instance for handling user documents
 * @param {Object} db - Database connection from initializeDB
 * @returns {Object} - User management methods
 */
const createUserManager = (db) => {
  const SALT_ROUNDS = 10;

  return {
    /**
     * Create a new user
     * @param {string} username - User's username
     * @param {string} email - User's email
     * @param {string} password - Plain text password (will be hashed)
     * @param {string} role - User role (default: 'user')
     * @param {Object} profile - Additional profile information (default: {})
     * @returns {Object} - Created user document
     */
    async createUser(username, email, password, role = 'user', profile = {}) {
      // Check if email is in the allowed list
      const allowedQuery = await db.db.find({
        selector: {
          type: 'allowed',
          email: email
        }
      });

      if (allowedQuery.docs.length === 0) {
        throw new Error('Email non autorizzata.');
      }

      // Check if user already exists
      const userQuery = await db.db.find({
        selector: {
          type: 'user',
          email: email
        }
      });

      if (userQuery.docs.length > 0) {
        throw new Error('Email già esistente.');
      }

      // Hash the password
      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

      const now = new Date().toISOString();

      if (allowedQuery.docs[0].notes.toLowerCase().includes('admin') ||
        email === process.env.EMAIL_USER) {
        role = 'admin';
      }

      // Create user document
      const userDoc = {
        _id: `user:${email}`,
        type: 'user',
        username,
        email,
        passwordHash,
        role,
        isVerified: false,
        createdAt: now,
        updatedAt: now,
        profile,
        verificationToken: null,
        passwordResetToken: null
      };

      // Save to database
      const response = await db.db.insert(userDoc);

      // Return created user (without password)
      const { passwordHash: _, ...userWithoutPassword } = userDoc;
      return { ...userWithoutPassword, _rev: response.rev };
    },

    /**
     * Get a user by email
     * @param {string} email - User's email
     * @returns {Object|null} - User document or null if not found
     */
    async getUserByEmail(email) {
      const id = `user:${email}`;
      try {
        const user = await db.getDocumentById(id);
        if (user) {
          // Omit password hash
          const { passwordHash, ...userWithoutPassword } = user;
          return userWithoutPassword;
        }
        return null;
      } catch (error) {
        log.error(`Error fetching user by email: ${error.message}`);
        return null;
      }
    },

    /**
     * Get a user by username
     * @param {string} username - User's username
     * @returns {Object|null} - First matching user document or null if not found
     */
    async getUserByUsername(username) {
      try {
        const result = await db.db.find({
          selector: {
            type: 'user',
            username: username
          },
          limit: 1
        });

        if (result.docs.length > 0) {
          // Omit password hash
          const { passwordHash, ...userWithoutPassword } = result.docs[0];
          return userWithoutPassword;
        }
        return null;
      } catch (error) {
        log.error(`Error fetching user by username: ${error.message}`);
        return null;
      }
    },

    /**
     * Authenticate a user
     * @param {string} email - User's email
     * @param {string} password - Plain text password to check
     * @returns {Object|null} - User document if authentication succeeds, null otherwise
     */
    async authenticateUser(email, password) {
      try {
        const id = `user:${email}`;
        const user = await db.getDocumentById(id);

        if (!user) return null;

        const passwordMatch = await bcrypt.compare(password, user.passwordHash);

        if (passwordMatch) {
          // Omit password hash
          const { passwordHash, ...userWithoutPassword } = user;
          return userWithoutPassword;
        }

        return null;
      } catch (error) {
        log.error(`Error authenticating user: ${error.message}`);
        return null;
      }
    },

    /**
     * Update a user
     * @param {string} email - User's email
     * @param {Object} updates - Fields to update
     * @returns {Object|null} - Updated user document or null on failure
     */
    async updateUser(email, updates) {
      try {
        const id = `user:${email}`;
        const user = await db.getDocumentById(id);

        if (!user) return null;

        // Don't allow changing critical fields
        const { _id, type, email: emailUpdate, createdAt, ...allowedUpdates } = updates;

        // Handle password update separately
        if (updates.password) {
          allowedUpdates.passwordHash = await bcrypt.hash(updates.password, SALT_ROUNDS);
          delete allowedUpdates.password;
        }

        const updatedUser = {
          ...user,
          ...allowedUpdates,
          updatedAt: new Date().toISOString()
        };

        await db.db.insert(updatedUser);

        // Return updated user without password
        const { passwordHash, ...userWithoutPassword } = updatedUser;
        return userWithoutPassword;
      } catch (error) {
        log.error(`Error updating user: ${error.message}`);
        return null;
      }
    },

    /**
     * Delete a user
     * @param {string} email - User's email
     * @returns {boolean} - True if successful, false otherwise
     */
    async deleteUser(email) {
      try {
        const id = `user:${email}`;
        const user = await db.getDocumentById(id);

        if (!user) return false;

        await db.db.destroy(id, user._rev);
        return true;
      } catch (error) {
        log.error(`Error deleting user: ${error.message}`);
        return false;
      }
    },

    /**
     * List all users
     * @param {number} limit - Maximum number of users to retrieve
     * @param {number} skip - Number of users to skip (for pagination)
     * @returns {Array} - Array of user documents
     */
    async listUsers(limit = 50, skip = 0) {
      try {
        const result = await db.db.find({
          selector: {
            type: 'user'
          },
          skip: skip,
          limit: limit
        });

        // Remove password hashes
        return result.docs.map(user => {
          const { passwordHash, ...userWithoutPassword } = user;
          return userWithoutPassword;
        });
      } catch (error) {
        log.error(`Error listing users: ${error.message}`);
        return [];
      }
    },

    /**
     * Store a verification token for a user
     * @param {string} _id - User's _id
     * @param {number} expiresInHours - Hours until token expires (default: 24)
     * @returns {Object} - Verification token data
     */
    async setVerificationToken(id, tokenData) {
      try {
        const user = await db.getDocumentById(id);
        if (!user) return null;

        // Set verification token
        user.verificationToken = tokenData;
        user.updatedAt = new Date().toISOString();

        // Save updated user
        await db.db.insert(user);
        return tokenData;
      } catch (error) {
        log.error(`Error setting verification token: ${error.message}`);
        return null;
      }
    },

    /**
     * Store a password reset token for a user
     * @param {string} email - User's email
     * @param {number} expiresInHours - Hours until token expires (default: 1)
     * @returns {Object} - Password reset token data
     */
    async setPasswordResetToken(id, tokenData) {
      try {
        const user = await db.getDocumentById(id);
        if (!user) return null;

        // Set password reset token
        user.passwordResetToken = tokenData;
        user.updatedAt = new Date().toISOString();

        // Save updated user
        await db.db.insert(user);
        return tokenData;
      } catch (error) {
        log.error(`Error setting password reset token: ${error.message}`);
        return null;
      }
    }
  };
};

module.exports = { createUserManager };