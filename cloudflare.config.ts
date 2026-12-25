export default {
  worker: {
    name: "marvel-vault",
    compatibilityDate: "2026-12-25",
    assets: {
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
};
