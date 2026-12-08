/*
Copyright 2026-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

// The Metrics Settings section of the General settings page: the service
// options that choose which collections report the per-collection
// ingestion metrics, and how often freshness lag is sampled. They
// are read and written through the service's config API, which answers only to
// those who may manage the service, and saved with the rest of the page.

import angular from "angular";

import mnSettingsClusterService from "./mn_settings_cluster_service.js";

const mnSettingsIngestionMetrics = "mnSettingsIngestionMetrics";
export default mnSettingsIngestionMetrics;

export const CONFIG_URL = "/_p/cbas/api/v1/config/service";
const STATS_URL = "/pools/default/stats/range/";

const MODE = "ingestionCollectionMetrics";
const PATTERNS = "ingestionCollectionMetricsPatterns";
const LIMIT = "ingestionCollectionMetricsLimit";
const INTERVAL = "dcpFreshnessSampleInterval";

// When a change to an option takes effect, said beside it once it is changed
// (pending, unless its tooltip says so) and after it is saved.
const NOW = {pending: "Takes effect as soon as the page is saved, without a restart.",
             saved: "Saved, and in effect without a restart."};

// The options shown, by their REST names, in the order shown.
export const SETTINGS = [
  {name: MODE, type: "mode", label: "Collections Reporting",
   help: "Which collections in this cluster report the per-collection ingestion metrics, such as each " +
         "collection's ingest rate and freshness lag on the Statistics page: none, those matching the " +
         "patterns below, or all of them.",
   effect: NOW},
  {name: PATTERNS, type: "patterns", label: "Collection Patterns",
   help: "One per line, as database.scope.collection. * matches any part of one name, and names left " +
         "off the end match everything: Default.sales selects every collection in the sales scope of " +
         "the Default database.",
   effect: NOW},
  {name: LIMIT, type: "number", label: "Limit per Node",
   help: "The most collections that report on each node, whatever is selected above. Past the limit, " +
         "collections are left out in name order and counted as excluded.",
   effect: NOW},
  {name: INTERVAL, type: "number", label: "Freshness Sample Interval (seconds)",
   help: "How often each node samples the KV high seqnos of the collections it ingests, to report how " +
         "far behind KV each collection and link is in time. Applies to every collection and link, " +
         "whatever collection-level metrics are set to. A change takes effect as each link next " +
         "connects, once saved. 0 stops sampling, and freshness lag then disappears from the " +
         "metrics and the ingestion status too.",
   // before the save, the tooltip says when a change applies
   effect: {pending: null,
            saved: "Saved. Takes effect as each link next connects; a link already connected keeps " +
                   "sampling at the old interval until then."}}
];

export const MODES = [
  {value: "off", label: "None"},
  {value: "selected", label: "Matching patterns"},
  {value: "all", label: "All"}
];

angular
  .module(mnSettingsIngestionMetrics, [mnSettingsClusterService])
  .controller("mnSettingsIngestionMetricsController",
              ["$scope", "$http", "$q", "mnSettingsClusterService", mnSettingsIngestionMetricsController]);

function mnSettingsIngestionMetricsController($scope, $http, $q, mnSettingsClusterService) {
  var vm = this;
  var loaded = {};
  var rbac = $scope.rbac || {cluster: {}};
  var settled = false;

  vm.settings = SETTINGS;
  // the sample interval drives every collection's and link's freshness lag, so it
  // stands apart from the collection-level options
  vm.collectionSettings = SETTINGS.filter(function (setting) { return setting.name !== INTERVAL; });
  vm.intervalSetting = SETTINGS.filter(function (setting) { return setting.name === INTERVAL; })[0];
  vm.modes = MODES;
  vm.values = null;
  vm.error = null;
  vm.unsupported = false;
  vm.nodes = null;
  // the config API answers only to those who may manage the service
  vm.canRead = !!(rbac.cluster.analytics && rbac.cluster.analytics.manage);
  // and the page's Save shows only to those who may change the cluster settings
  vm.canEdit = vm.canRead && !!(rbac.cluster.pools && rbac.cluster.pools.write);

  vm.isShown = isShown;
  vm.hasChanges = hasChanges;
  vm.effectOf = effectOf;
  // the options saved since the page loaded
  vm.saved = {};

  mnSettingsClusterService.registerSubmitCallback(submit);
  // a failed or forbidden load must not keep the rest of the page from saving
  mnSettingsClusterService.registerInitChecker(() => settled);

  load();
  loadNodes();

  function load() {
    if (!vm.canRead) {
      settled = true;
      return $q.resolve();
    }
    return $http.get(CONFIG_URL).then(function (resp) {
      // Until a rolling upgrade completes, even a 3.1 node runs the older release's
      // service, which has none of these options and refuses them.
      vm.unsupported = !resp.data || !(MODE in resp.data);
      if (vm.unsupported) {
        vm.values = null;
        return;
      }
      SETTINGS.forEach(function (setting) {
        loaded[setting.name] = resp.data[setting.name];
      });
      loaded[PATTERNS] = (loaded[PATTERNS] || []).filter(Boolean).join("\n");
      vm.values = Object.assign({}, loaded);
    }, fail).finally(function () {
      settled = true;
    });
  }

  // How many collections report, and how many the limit leaves out, on each
  // node now; from the stats, which a stats reader may see without the config.
  function loadNodes() {
    return $http({
      url: STATS_URL,
      method: "POST",
      mnHttp: {group: "global", isNotForm: true},
      data: [{
        metric: [{label: "name", value: "cbas_ingestion_collection_metrics_collections"}],
        nodesAggregation: "none",
        start: -60,
        step: 10
      }, {
        metric: [{label: "name", value: "cbas_ingestion_collection_metrics_limit"}],
        nodesAggregation: "none",
        start: -60,
        step: 10
      }]
    }).then(function (resp) {
      vm.nodes = nodeCounts(resp.data);
    }, function () {
      vm.nodes = null;
    });
  }

  // A number box that is emptied, or holds what its min refuses, leaves its
  // model undefined; such a value is never sent, and the save is refused.
  function isInvalid(setting) {
    var value = vm.values && vm.values[setting.name];
    return setting.type === "number" && !(typeof value === "number" && isFinite(value) && value >= 0);
  }

  function isShown(setting) {
    return setting.name !== PATTERNS || (vm.values && vm.values[MODE] === "selected");
  }

  // Only what was changed is sent: a saved option is stored for good, which
  // would pin today's default and undo another admin's change made since load.
  function changes() {
    var body = {};
    if (!vm.values) {
      return body;
    }
    SETTINGS.forEach(function (setting) {
      if (vm.values[setting.name] !== loaded[setting.name] && !isInvalid(setting)) {
        body[setting.name] = vm.values[setting.name];
      }
    });
    if (PATTERNS in body) {
      // a list on the server, and a save replaces it whole
      body[PATTERNS] = String(body[PATTERNS] || "").split(/[\n,]+/)
        .map(function (p) { return p.trim(); }).filter(Boolean);
    }
    return body;
  }

  // What to say about when the option's change takes effect: while it is
  // changed but not saved, and once it has been saved; null otherwise.
  function effectOf(setting) {
    if (!vm.values || isInvalid(setting)) {
      return null;
    }
    if (vm.values[setting.name] !== loaded[setting.name]) {
      return setting.effect.pending;
    }
    return vm.saved[setting.name] ? setting.effect.saved : null;
  }

  function hasChanges() {
    return Object.keys(changes()).length > 0;
  }

  function submit() {
    if (!vm.canEdit || !vm.values) {
      return $q.resolve();
    }
    // the page's Save is gated on its form being changed, not on it being valid
    var invalid = SETTINGS.filter(isInvalid).map(function (setting) { return setting.label; });
    if (invalid.length) {
      vm.error = invalid.join(" and ") + " must be a number, 0 or more. Nothing in Metrics Settings was saved.";
      return $q.reject({data: vm.error});
    }
    var body = changes();
    if (!Object.keys(body).length) {
      return $q.resolve();
    }
    vm.error = null;
    return $http.put(CONFIG_URL, body, {mnHttp: {isNotForm: true}}).then(function (resp) {
      // only what was sent is now loaded, and saved
      Object.keys(body).forEach(function (name) {
        loaded[name] = vm.values[name];
        vm.saved[name] = true;
      });
      return resp;
    }, function (resp) {
      fail(resp);
      return $q.reject(resp);
    });
  }

  function fail(resp) {
    var errors = resp && resp.data && (resp.data.errors || resp.data);
    vm.error = typeof errors === "string" ? errors :
      errors ? JSON.stringify(errors) : (resp && resp.statusText) || "The settings could not be read.";
  }
}

// [{node, emitted, excluded, limit}] sorted by node, from the two series the
// stats request asks for; null when no node reports them (an older service).
export function nodeCounts(data) {
  var byNode = {};
  function latest(values) {
    for (var i = (values || []).length - 1; i >= 0; i--) {
      var v = Number(values[i][1]);
      if (!isNaN(v)) {
        return v;
      }
    }
    return undefined;
  }
  function entry(metric) {
    var node = (metric.nodes && metric.nodes[0]) || metric.instance || "";
    return byNode[node] || (byNode[node] = {node: node, emitted: 0, excluded: 0, limit: undefined});
  }
  ((data && data[0] && data[0].data) || []).forEach(function (series) {
    var value = latest(series.values);
    if (value !== undefined && (series.metric.state === "emitted" || series.metric.state === "excluded")) {
      entry(series.metric)[series.metric.state] = value;
    }
  });
  ((data && data[1] && data[1].data) || []).forEach(function (series) {
    var value = latest(series.values);
    if (value !== undefined) {
      entry(series.metric).limit = value;
    }
  });
  var nodes = Object.keys(byNode).sort().map(function (node) { return byNode[node]; });
  return nodes.length ? nodes : null;
}
