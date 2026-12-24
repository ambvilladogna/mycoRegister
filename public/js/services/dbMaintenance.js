// Admin diagnostics for the local database

// IndexedDB storage used by the app (null if the browser does not tell)
async function getStorageEstimate() {
    if (!navigator.storage?.estimate) return null;
    const { quota, usage } = await navigator.storage.estimate();
    return {
        usageInMB: (usage / 1024 / 1024).toFixed(2),
        quotaInMB: (quota / 1024 / 1024).toFixed(2),
        usagePercentage: ((usage / quota) * 100).toFixed(2)
    };
}

export { getStorageEstimate };
