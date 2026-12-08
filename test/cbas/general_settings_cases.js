/*
Copyright 2026-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

// The Settings section's General page and its tabs: the per-collection
// ingestion metrics options on General, judged by what they send to the
// service's config API and what they show, and where the page's sections and
// tabs sit.
//
// The metrics section is built the way the router builds it: from the view the
// General state declares, its controller under the alias that view names and
// its template compiled against it. Only $http is stubbed, answered as the
// config and stats endpoints would answer.

import angular from "angular";
import uiRouter from "@uirouter/angularjs";

import mnSettings from "/ui/app/mn_admin/mn_settings_config.js";
import mnPluggableUiRegistry from "/ui/app/components/mn_pluggable_ui_registry.js";
import mnSettingsIngestionMetrics, {nodeCounts}
  from "/ui/app/mn_admin/mn_settings_ingestion_metrics_controller.js";
import ingestionMetricsTemplate from "/ui/app/mn_admin/mn_settings_ingestion_metrics.html";
import generalTemplate from "/ui/app/mn_admin/mn_settings_cluster.html";
import blobStorageTemplate from "/ui/app/mn_admin/mn_settings_blob_storage.html";
import settingsTemplate from "/ui/app/mn_admin/mn_settings.html";
import statisticsTemplate from "/ui/app/mn_admin/mn_statistics.html";

import {makeHttp} from "./stubs.js";
import {ok, equal, contains, omits} from "./assert.js";
import {type} from "./dom.js";

const CONFIG_URL = "/_p/cbas/api/v1/config/service";
const STATS_URL = "/pools/default/stats/range/";

const CONFIG = {
  ingestionCollectionMetrics: "off",
  ingestionCollectionMetricsPatterns: [],
  ingestionCollectionMetricsLimit: 200,
  dcpFreshnessSampleInterval: 5
};

// What the stats endpoint answers for the two series the section asks for.
const STATS = [{data: [
  {metric: {state: "emitted", nodes: ["n2:8091"]}, values: [[1, "3"], [2, "4"]]},
  {metric: {state: "excluded", nodes: ["n2:8091"]}, values: [[1, "0"], [2, "1"]]},
  {metric: {state: "emitted", nodes: ["n1:8091"]}, values: [[2, "5"], [3, "NaN"]]}
]}, {data: [
  {metric: {nodes: ["n1:8091"]}, values: [[2, "5"]]},
  {metric: {nodes: ["n2:8091"]}, values: [[2, "5"]]}
]}];

const ADMIN = {cluster: {analytics: {manage: true}, pools: {write: true}, settings: {read: true}}};

let counter = 0;

// `config` overrides what the service answers (null: an older service with none
// of these options); `rbac` the viewer's permissions; `saveError` the rejection
// its PUT answers with, and `loadError` its GET.
function makeEnv(options) {
  options = options || {};
  const stored = options.config === null ? {otherOption: 1} :
    Object.assign({}, CONFIG, options.config || {});
  const requests = [];
  const state = {handler: function () { return undefined; }};

  const moduleName = 'generalSettingsTestEnv' + (counter += 1);
  angular.module(moduleName, [])
    .config(['$provide', function ($provide) {
      $provide.value('$rootElement', angular.element(document.createElement('div')));
      // registered by app.js in the product
      $provide.constant('IEC', {Ki: 1024, Mi: 1048576, Gi: 1073741824});
      $provide.factory('$http', ['$q', function ($q) {
        const http = makeHttp($q, state);
        const recorded = function (config) {
          requests.push(config);
          return http(config);
        };
        ['get', 'put', 'post'].forEach(function (method) {
          recorded[method] = function (url, data, config) {
            return recorded(Object.assign({}, config, {method: method.toUpperCase(), url: url, data: data}));
          };
        });
        return recorded;
      }]);
    }]);

  const injector = angular.injector(['ng', uiRouter, mnSettingsIngestionMetrics, moduleName]);
  const $rootScope = injector.get('$rootScope');
  const $q = injector.get('$q');
  const clusterService = injector.get('mnSettingsClusterService');
  clusterService.clearSubmitCallbacks();
  clusterService.clearInitChecker();

  state.handler = function (config) {
    if (config.url === CONFIG_URL && config.method === 'GET') {
      if (options.loadError) {
        return $q.reject(options.loadError);
      }
      return $q.resolve({data: angular.copy(stored)});
    }
    if (config.url === CONFIG_URL && config.method === 'PUT') {
      if (options.saveError) {
        return $q.reject(options.saveError);
      }
      Object.assign(stored, config.data);
      return $q.resolve({data: {restartRequired: false}});
    }
    if (config.url === STATS_URL) {
      return options.stats === null ? $q.reject({status: 403}) :
        $q.resolve({data: angular.copy(options.stats || STATS)});
    }
    return $q.reject({status: 404, data: 'unexpected ' + config.method + ' ' + config.url});
  };

  const scope = $rootScope.$new();
  scope.rbac = options.rbac || ADMIN;
  const env = {
    injector: injector,
    requests: requests,
    scope: scope,
    digest: function () { $rootScope.$digest(); },
    // what the General page's Save does for this section
    submit: function () {
      const settled = {};
      $q.all(clusterService.getSubmitCallbacks().map(function (cb) { return cb(); }))
        .then(function () { settled.ok = true; }, function (e) { settled.error = e; });
      $rootScope.$digest();
      return settled;
    },
    initialized: function () {
      return clusterService.getInitChecker().every(function (check) { return check(); });
    },
    puts: function () {
      return requests.filter(function (r) { return r.method === 'PUT' && r.url === CONFIG_URL; });
    },
    gets: function () {
      return requests.filter(function (r) { return r.method === 'GET' && r.url === CONFIG_URL; });
    },
    render: function () {
      const element = angular.element('<div></div>');
      element.html(ingestionMetricsTemplate);
      document.body.appendChild(element[0]);
      injector.get('$compile')(element)(scope);
      $rootScope.$digest();
      return element[0];
    }
  };
  env.controller = injector.get('$controller')(
    'mnSettingsIngestionMetricsController as ingestionMetricsCtl', {$scope: scope});
  $rootScope.$digest();
  return env;
}

// The text of the info icon beside an option; null if it has none.
function helpOf(root, name) {
  const icon = root.querySelector('#' + name).closest('.formrow').querySelector('.icon-info[uib-tooltip]');
  return icon && icon.getAttribute('uib-tooltip').trim();
}

function textOf(root) {
  return root.textContent.replace(/\s+/g, ' ');
}

// The general settings state as the router knows it, from the real module.
function settingsStates() {
  const moduleName = 'generalSettingsStates' + (counter += 1);
  angular.module(moduleName, [])
    .config(['$provide', '$stateProvider', function ($provide, $stateProvider) {
      $provide.value('$rootElement', angular.element(document.createElement('div')));
      $stateProvider
        .state('app', {abstract: true})
        .state('app.admin', {abstract: true});
    }]);
  const injector = angular.injector(['ng', uiRouter, moduleName, mnSettings]);
  return injector.get('$state');
}

// Where `needle` first appears in `html`, failing if it does not.
function at(html, needle) {
  const index = html.indexOf(needle);
  ok(index >= 0, 'the page has no ' + needle);
  return index;
}

export default [

  // --------------------------------------------------- ingestion metrics

  ['the collection-level metrics section loads every option, with its current value', function () {
    const env = makeEnv({config: {ingestionCollectionMetrics: "selected",
                                  ingestionCollectionMetricsPatterns: ["Default.sales", "*.*.orders"],
                                  ingestionCollectionMetricsLimit: 50,
                                  dcpFreshnessSampleInterval: 10}});
    const root = env.render();
    equal(root.querySelector('#ingestionCollectionMetrics-selected').checked, true);
    equal(root.querySelector('#ingestionCollectionMetricsPatterns').value, "Default.sales\n*.*.orders",
          'the patterns, one per line');
    equal(root.querySelector('#ingestionCollectionMetricsLimit').value, "50");
    equal(root.querySelector('#dcpFreshnessSampleInterval').value, "10");
    ok(env.initialized(), 'the page can save once the section has loaded');
  }],

  ['collection-level metrics sit collapsed under Metrics Settings, the sample interval beside them', function () {
    const root = makeEnv().render();
    contains(textOf(root), "Metrics Settings");
    const header = root.querySelector('#collection-metrics-disclosure');
    equal(header.textContent.trim(), "Collection-level Metrics");
    const body = root.querySelector('#collection-metrics-settings');
    ok(body.classList.contains('ng-hide'), 'collapsed at first');
    const interval = root.querySelector('#dcpFreshnessSampleInterval');
    ok(interval && !body.contains(interval),
       'the sample interval drives every collection and link, so it stands outside the collection-level header');
    header.click();
    ok(!body.classList.contains('ng-hide'), 'opened by its header');
  }],

  ['each option says what it does behind its info icon', function () {
    const root = makeEnv({config: {ingestionCollectionMetrics: "selected"}}).render();
    Object.keys(CONFIG).forEach(function (name) {
      const icon = root.querySelector('#' + name).closest('.formrow').querySelector('.icon-info[uib-tooltip]');
      ok(icon && icon.getAttribute('uib-tooltip').trim(), name + ' has no explanation');
    });
    const help = helpOf(root, 'dcpFreshnessSampleInterval');
    contains(help, "ingestion status");
    contains(help, "takes effect as each link next connects, once saved",
             'the interval does not apply at once, and the page must say so');
    contains(help, "every collection and link", 'it is not only for collection-level metrics');
  }],

  ['a changed option says when the change takes effect, before and after it is saved', function () {
    const env = makeEnv();
    const root = env.render();
    const effect = function (name) {
      const note = root.querySelector('#' + name + '-effect');
      return note && note.textContent.replace(/\s+/g, ' ').trim();
    };
    equal(root.querySelectorAll('.setting-effect').length, 0, 'nothing is said of unchanged options');

    type(root.querySelector('#dcpFreshnessSampleInterval'), "10");
    root.querySelector('#ingestionCollectionMetrics-all').click();
    env.digest();
    equal(effect('dcpFreshnessSampleInterval'), null, 'the interval says when it applies in its tooltip');
    contains(effect('ingestionCollectionMetrics'), "as soon as the page is saved");
    equal(effect('ingestionCollectionMetricsLimit'), null, 'only the changed options');

    equal(env.submit().ok, true);
    env.digest();
    contains(effect('dcpFreshnessSampleInterval'), "Saved. Takes effect as each link next connects");
    contains(effect('ingestionCollectionMetrics'), "Saved, and in effect");

    root.querySelector('#ingestionCollectionMetrics-off').click();
    env.digest();
    contains(effect('ingestionCollectionMetrics'), "as soon as the page is saved", 'changed again, it is pending again');
  }],

  ['a refused save leaves the change pending', function () {
    const env = makeEnv({saveError: {status: 400, data: {errors: "no"}}});
    const root = env.render();
    root.querySelector('#ingestionCollectionMetrics-all').click();
    env.digest();
    ok(env.submit().error, 'the save failed');
    env.digest();
    contains(root.querySelector('#ingestionCollectionMetrics-effect').textContent, "as soon as the page is saved");
  }],

  ['the patterns are offered only while the mode is Matching patterns', function () {
    const env = makeEnv();
    const root = env.render();
    equal(root.querySelector('#ingestionCollectionMetricsPatterns'), null, 'off');
    root.querySelector('#ingestionCollectionMetrics-selected').click();
    env.digest();
    ok(root.querySelector('#ingestionCollectionMetricsPatterns'), 'selected');
    root.querySelector('#ingestionCollectionMetrics-all').click();
    env.digest();
    equal(root.querySelector('#ingestionCollectionMetricsPatterns'), null, 'all');
  }],

  ['saving sends only what changed, the patterns as a list', function () {
    const env = makeEnv();
    const root = env.render();
    equal(env.controller.hasChanges(), false, 'nothing changed yet');
    equal(env.submit().ok, true);
    equal(env.puts().length, 0, 'an unchanged section sends nothing');

    root.querySelector('#ingestionCollectionMetrics-selected').click();
    env.digest();
    type(root.querySelector('#ingestionCollectionMetricsPatterns'), " Default.sales \n\n*.*.orders\n");
    env.digest();
    equal(env.controller.hasChanges(), true);
    equal(env.submit().ok, true);
    equal(env.puts().length, 1);
    equal(JSON.stringify(env.puts()[0].data),
          JSON.stringify({ingestionCollectionMetrics: "selected",
                          ingestionCollectionMetricsPatterns: ["Default.sales", "*.*.orders"]}),
          'the limit and interval were left alone, so they are not pinned');
  }],

  ['the limit and the sample interval save as numbers', function () {
    const env = makeEnv();
    const root = env.render();
    type(root.querySelector('#ingestionCollectionMetricsLimit'), "25");
    type(root.querySelector('#dcpFreshnessSampleInterval'), "0");
    env.digest();
    env.submit();
    equal(JSON.stringify(env.puts()[0].data),
          JSON.stringify({ingestionCollectionMetricsLimit: 25, dcpFreshnessSampleInterval: 0}));
  }],

  ['a refused save says why and fails the page save', function () {
    const env = makeEnv({saveError: {status: 400, data: {errors: {ingestionCollectionMetricsLimit: "bad"}}}});
    const root = env.render();
    type(root.querySelector('#ingestionCollectionMetricsLimit'), "7");
    env.digest();
    ok(env.submit().error, 'the page must not report success');
    env.digest();
    contains(textOf(root), "ingestionCollectionMetricsLimit");
  }],

  ['an emptied number refuses the save, sends nothing and is not called saved', function () {
    const env = makeEnv();
    const root = env.render();
    root.querySelector('#ingestionCollectionMetrics-all').click();
    type(root.querySelector('#ingestionCollectionMetricsLimit'), "");
    type(root.querySelector('#dcpFreshnessSampleInterval'), "-1");
    env.digest();
    equal(root.querySelector('#ingestionCollectionMetricsLimit-effect'), null,
          'an emptied box is not said to take effect');
    ok(env.submit().error, 'the page must not report success');
    env.digest();
    equal(env.puts().length, 0, 'not even the valid mode is sent while the section is invalid');
    contains(textOf(root), "Limit per Node and Freshness Sample Interval (seconds) must be a number");
    equal(root.querySelectorAll('.setting-effect').length, 1, 'only the pending mode note');
    contains(root.querySelector('#ingestionCollectionMetrics-effect').textContent, "as soon as the page is saved");

    type(root.querySelector('#ingestionCollectionMetricsLimit'), "20");
    type(root.querySelector('#dcpFreshnessSampleInterval'), "5");
    env.digest();
    equal(env.submit().ok, true, 'saves once corrected');
    env.digest();
    equal(JSON.stringify(env.puts()[0].data),
          JSON.stringify({ingestionCollectionMetrics: "all", ingestionCollectionMetricsLimit: 20}),
          'the interval is back at its loaded value, so it is not sent');
    equal(root.querySelector('#dcpFreshnessSampleInterval-effect'), null, 'and not called saved');
    contains(root.querySelector('#ingestionCollectionMetricsLimit-effect').textContent, "Saved");
  }],

  ['without permission to manage the service, nothing is read and the page still saves', function () {
    const env = makeEnv({rbac: {cluster: {pools: {write: true}, settings: {read: true}}}});
    const root = env.render();
    equal(env.gets().length, 0, 'the config API would refuse');
    contains(textOf(root), "permission to manage the Analytics service");
    equal(root.querySelector('#ingestionCollectionMetricsLimit'), null);
    ok(env.initialized(), 'the rest of the page is not held up');
    equal(env.submit().ok, true);
    equal(env.puts().length, 0);
  }],

  ['a viewer who cannot save the page sees the values read-only', function () {
    const env = makeEnv({rbac: {cluster: {analytics: {manage: true}, pools: {write: false},
                                          settings: {read: true}}}});
    const root = env.render();
    ['#ingestionCollectionMetrics-off', '#ingestionCollectionMetricsLimit', '#dcpFreshnessSampleInterval']
      .forEach(function (sel) {
        equal(root.querySelector(sel).disabled, true, sel + ' is editable');
      });
    env.controller.values.ingestionCollectionMetricsLimit = 3;
    env.submit();
    equal(env.puts().length, 0, 'nothing is sent');
  }],

  ['an older service, without these options, gets a note instead of a form', function () {
    const env = makeEnv({config: null});
    const root = env.render();
    contains(textOf(root), "not available until every node runs 3.1");
    equal(root.querySelector('#ingestionCollectionMetricsLimit'), null);
    ok(env.initialized());
  }],

  ['a failed load says so and does not hold up the page', function () {
    const env = makeEnv({loadError: {status: 500, data: "the service is restarting"}});
    const root = env.render();
    contains(textOf(root), "the service is restarting");
    ok(env.initialized());
    equal(env.submit().ok, true);
    equal(env.puts().length, 0);
  }],

  ['each node shows how many collections report and how many the limit leaves out', function () {
    const nodes = nodeCounts(STATS);
    equal(JSON.stringify(nodes), JSON.stringify([
      {node: "n1:8091", emitted: 5, excluded: 0, limit: 5},
      {node: "n2:8091", emitted: 4, excluded: 1, limit: 5}]), 'the latest number on each node');
    equal(nodeCounts([{data: []}, {data: []}]), null, 'no node reports them');

    const root = makeEnv().render();
    const table = root.querySelector('#collection-metrics-nodes');
    ok(table, 'the counts are shown');
    contains(textOf(table), "n2:8091 4 1 5");

    equal(makeEnv({stats: null}).render().querySelector('#collection-metrics-nodes'), null,
          'no stats, no table');
  }],

  // ------------------------------------------------------------- layout

  ['Current Version is last on the left, and the metrics are on the right', function () {
    const name = at(generalTemplate, 'id="cluster-name-field"');
    const version = at(generalTemplate, 'ui-view="notifications"');
    const quota = at(generalTemplate, 'mn-memory-quota=');
    const splitter = at(generalTemplate, 'vertical-page-splitter');
    const metrics = at(generalTemplate, 'ui-view="ingestionMetrics"');
    ok(name < quota && quota < version && version < splitter, 'Current Version last in the left-hand column');
    ok(splitter < at(generalTemplate, 'ui-view="autofailover"') && splitter < metrics,
       'the metrics settings are in the right-hand column');
    omits(generalTemplate, "Blob Storage Settings", 'blob storage has a tab of its own');
    contains(blobStorageTemplate, "Blob Storage Settings");
    contains(blobStorageTemplate, 'type="submit"', 'and its own Save');
  }],

  ['General and Blob Storage are states of their own, each saving its own section', function () {
    const $state = settingsStates();
    const general = $state.get('app.admin.settings.cluster');
    ok(general.views.ingestionMetrics || general.views['ingestionMetrics@app.admin.settings.cluster'],
       'General has the metrics view');
    equal(general.views['ingestionMetrics@app.admin.settings.cluster'].controller,
          'mnSettingsIngestionMetricsController as ingestionMetricsCtl', 'under the alias its template reads');
    equal(general.resolve.settingsSection(), "general");
    const blob = $state.get('app.admin.settings.blobStorage');
    ok(blob, 'Blob Storage has a state');
    equal(blob.url, '/blobStorage');
    equal(blob.resolve.settingsSection(), "blobStorage");
    equal(blob.views[''].controller, 'mnSettingsClusterController as settingsClusterCtl');
  }],

  ['the tabs run General, Blob Storage, the plugged-in tabs, then Alerts', function () {
    const moduleName = 'settingsTabsTest' + (counter += 1);
    angular.module(moduleName, [mnPluggableUiRegistry])
      .config(['mnPluggableUiRegistryProvider', function (registry) {
        // as cbas-ui registers its External Functions tab
        registry.registerConfig({name: 'External Functions', state: 'app.admin.settings.externalFunctions',
                                 plugIn: 'settingsTab', after: 'buckets'});
      }]);
    const injector = angular.injector(['ng', moduleName]);
    const scope = injector.get('$rootScope').$new();
    scope.rbac = {cluster: {settings: {read: true}}};
    const element = angular.element('<div></div>');
    element.html(settingsTemplate);
    injector.get('$compile')(element)(scope);
    scope.$digest();
    const tabs = Array.from(element[0].querySelectorAll('nav > a')).map(a => a.textContent.trim());
    equal(JSON.stringify(tabs), JSON.stringify(["General", "Blob Storage", "External Functions", "Alerts"]));
  }],

  // ---------------------------------------------------------- statistics

  ['the Statistics page points at these settings when no collection reports', function () {
    const empty = new DOMParser().parseFromString(statisticsTemplate, "text/html")
      .querySelector('.cbas-collection-picker-none');
    ok(empty, 'the empty case is explained');
    const link = empty.querySelector('a[ui-sref="app.admin.settings.cluster"]');
    ok(link, 'with a link to the General settings page');
    contains(textOf(empty), "Collection-level Metrics");
  }]
];
