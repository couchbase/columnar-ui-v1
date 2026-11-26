/*
Copyright 2026-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

// The Analytics collection picker on the Statistics page.
//
// The per-collection charts are "@items" stats: the group header offers a
// collection, and the stats request carries it as database/scope/collection
// labels. These cases drive the real description module and the real
// mnStatisticsNewService; only $http and mnPoolDefault are stubbed.

import angular from "angular";

import statsDesc from "/ui/app/mn_admin/mn_statistics_description.js";
import mnStatisticsNewService from "/ui/app/mn_admin/mn_statistics_service.js";
import chartTemplate from "/ui/app/mn_admin/mn_statistics_chart_directive.html";

import {makeHttp} from "./stubs.js";
import {ok, equal} from "./assert.js";

const RECORDS = "@cbas-.@items.cbas_ingestion_collection_records_total";
const LAG = "@cbas-.@items.cbas_dcp_freshness_lag_seconds";

var counter = 0;

function makeEnv() {
  var state = {handler: function () { return undefined; }};
  var requests = [];
  var moduleName = 'statsTestStubs' + (counter += 1);
  angular.module(moduleName, [])
    .config(['$provide', function ($provide) {
      $provide.factory('$http', ['$q', function ($q) {
        var http = makeHttp($q, state);
        return function (config) {
          requests.push(config);
          return http(config);
        };
      }]);
      // ui-router is not loaded here; mnPoller reaches $state through
      // mnHelper, but none of these cases navigates
      $provide.value('$state', {params: {}, current: {}, go: function () {}});
      // what angular.bootstrap would supply; $location needs it
      $provide.value('$rootElement', angular.element(document.body));
      // the service imports mnPermissions from mn_pool_default.js, which does
      // not register it; in the app another module does
      $provide.value('mnPermissions', {
        export: {cluster: {collection: {'.:.:.': {stats: {read: true}}}}}
      });
      $provide.value('mnPoolDefault', {
        export: {
          compat: {atLeast70: true, atLeast71: true, atLeast72: true,
                   atLeast76: true, atLeast764: true},
          isEnterprise: true
        },
        get: function () { return Promise.resolve({}); }
      });
    }]);
  var injector = angular.injector(['ng', mnStatisticsNewService, moduleName]);
  return {
    service: injector.get('mnStatisticsNewService'),
    $q: injector.get('$q'),
    digest: function () { injector.get('$rootScope').$digest(); },
    onHttp: function (handler) { state.handler = handler; },
    requests: requests,
    injector: injector
  };
}

// The labels a range request selects on, as {label: value}.
function labelsOf(cfg) {
  return cfg.metric.reduce(function (acc, one) {
    if (one.label) {
      acc[one.label] = one.value;
    }
    return acc;
  }, {});
}

function packFor(stat, item, bucket) {
  var env = makeEnv();
  return env.service.packStatsConfig({
    bucket: bucket,
    node: "all",
    zoom: "minute",
    stats: {[stat]: true},
    items: {cbas: item},
    specificStat: false
  });
}

function series(metric, values) {
  return {metric: metric, values: values || [[1, "1"]]};
}

export default [

  // ------------------------------------------------------------ description

  ['both per-collection stats are offered, with a title, unit and description', function () {
    [RECORDS, LAG].forEach(function (path) {
      var desc = statsDesc["7.6.4"].stats["@cbas-"]["@items"][path.split(".").pop()];
      ok(desc, path + ' is in the 7.6.4 description');
      ok(desc.title && desc.unit && desc.desc, path + ' has title, unit and desc');
    });
  }],

  ['the per-bucket Analytics stats are still there beside the new subtree', function () {
    ok(statsDesc["7.6.4"].stats["@cbas-"]["cbas_incoming_records_total"],
       'adding "@items" must not replace the existing "@cbas-" stats');
  }],

  ['every description survives the tooltip binding of the chart title', function () {
    // the title's uib-tooltip-html attribute is interpolated, then parsed as
    // an expression; a description wrapped there in a quoted literal ends at
    // its first apostrophe, and the lexer error leaves the page with no charts
    var attr = new DOMParser().parseFromString(chartTemplate, "text/html")
        .querySelector("[uib-tooltip-html]").getAttribute("uib-tooltip-html");
    var env = makeEnv();
    var $interpolate = env.injector.get('$interpolate');
    var $parse = env.injector.get('$parse');
    var paths = describedPaths(statsDesc["7.6.4"].stats, "");
    ok(paths.length > 100, 'expected the whole catalogue, got ' + paths.length);
    paths.map(function (path) {
      return env.service.getStatsDesc({[path]: true});
    }).concat(["<b>It's</b><p>a \"quoted\" {{brace}} and a \\ backslash</p>"])
      .forEach(function (html) {
        var scope = {desc: html};
        var value;
        try {
          value = $parse($interpolate(attr)(scope))(scope);
        } catch (e) {
          throw new Error('the tooltip cannot bind ' + html + ': ' + e.message);
        }
        equal(value, html, 'the tooltip shows the description as written');
      });
  }],

  // ---------------------------------------------------------- label mapping

  ['a picked collection becomes database, scope and collection labels', function () {
    var item = statsDesc.encodeCbasCollectionItem("Default", "s", "c");
    var labels = labelsOf(packFor(RECORDS, item)[0]);
    equal(labels.name, "cbas_ingestion_collection_records_total");
    equal(labels.database, "Default");
    equal(labels.scope, "s");
    equal(labels.collection, "c");
    equal(labels.cbas, undefined, 'the item key itself must not reach the server');
  }],

  ['names containing "/" and "." survive the round trip', function () {
    var item = statsDesc.encodeCbasCollectionItem("d.b", "a/b", "c.d/e");
    var labels = labelsOf(packFor(LAG, item)[0]);
    equal(labels.database, "d.b");
    equal(labels.scope, "a/b");
    equal(labels.collection, "c.d/e");
  }],

  ['"All collections" sends no collection labels', function () {
    ["", undefined].forEach(function (item) {
      var labels = labelsOf(packFor(RECORDS, item)[0]);
      equal(labels.database, undefined);
      equal(labels.scope, undefined);
      equal(labels.collection, undefined);
      equal(labels.cbas, undefined);
    });
  }],

  ['an unreadable item falls back to all collections rather than a bogus label', function () {
    ["junk", "[1,2,3]", "[\"a\",\"b\"]", "[\"a\",\"\",\"c\"]"].forEach(function (item) {
      var labels = labelsOf(packFor(RECORDS, item)[0]);
      equal(labels.collection, undefined, item);
      equal(labels.cbas, undefined, item);
    });
  }],

  ['the KV source bucket label is never filtered on', function () {
    // OI hides the bucket selector, but ?scenarioBucket= still reaches the page
    [RECORDS, LAG].forEach(function (stat) {
      var cfg = packFor(stat, "", "travel-sample")[0];
      equal(labelsOf(cfg).bucket, undefined,
            stat + ': a dashboard bucket must not filter the KV source bucket label');
    });
  }],

  ['the ingest rate is summed and the lag takes the worst', function () {
    var records = packFor(RECORDS, "")[0];
    equal(JSON.stringify(records.applyFunctions), '["irate","sum"]');
    equal(records.nodesAggregation, "sum");
    var lag = packFor(LAG, "")[0];
    equal(JSON.stringify(lag.applyFunctions), '["max"]');
    equal(lag.nodesAggregation, "max");
  }],

  // ------------------------------------------------------------ option list

  ['options are the reporting collections, once each, sorted, after "All"', function () {
    var items = statsDesc.cbasCollectionItems([{data: [
      series({database: "Default", scope: "s", collection: "z", nodes: ["n1"]}),
      series({database: "Default", scope: "s", collection: "a", nodes: ["n1"]}),
      series({database: "Default", scope: "s", collection: "z", nodes: ["n2"]}),
      series({database: "db2", scope: "s", collection: "b", nodes: ["n1"]}),
      series({scope: "s", collection: "nodb", nodes: ["n1"]})
    ]}, {data: []}]);
    equal(JSON.stringify(items.labels), '["All collections","db2.s.b","s.a","s.z"]');
    equal(items.values[0], "");
    equal(items.values[3], statsDesc.encodeCbasCollectionItem("Default", "s", "z"));
    equal(items.count, 3);
    equal(items.excluded, 0);
  }],

  ['the excluded count is the latest sample', function () {
    var items = statsDesc.cbasCollectionItems([{data: []}, {data: [
      series({}, [[1, "4"], [2, "6"], [3, "NaN"]])
    ]}]);
    equal(items.count, 0);
    equal(items.excluded, 6);
  }],

  ['no answer at all is an empty picker, not an error', function () {
    [undefined, [], [{}], [{data: []}]].forEach(function (results) {
      var items = statsDesc.cbasCollectionItems(results);
      equal(items.count, 0);
      equal(items.excluded, 0);
      equal(JSON.stringify(items.values), '[""]');
    });
  }],

  ['the picker asks for the per-collection series and the excluded count', function () {
    var env = makeEnv();
    env.onHttp(function (config) {
      if (config.url !== '/pools/default/stats/range/') {
        return undefined;
      }
      return env.$q.resolve({data: [
        {data: [series({database: "Default", scope: "s", collection: "c", nodes: ["n1"]})]},
        {data: [series({nodes: ["n1"]}, [[1, "2"]])]}
      ]});
    });
    var result;
    env.service.getCbasCollectionItems("hour").then(function (items) { result = items; });
    env.digest();

    var request = env.requests.filter(function (config) {
      return config.url === '/pools/default/stats/range/';
    }).pop();
    ok(request, 'a stats/range request was sent');
    equal(labelsOf(request.data[0]).name, "cbas_ingestion_collection_records_total");
    equal(request.data[0].nodesAggregation, "none", 'per-node series keep their labels');
    ok(request.data[0].start <= -3600, 'the list covers the whole zoom, got ' + request.data[0].start);
    equal(labelsOf(request.data[1]).state, "excluded");

    ok(result, 'the options were produced');
    equal(result.count, 1);
    equal(result.labels[1], "s.c");
    equal(result.excluded, 2);
  }],

  ['the preset dashboard has the collection group with both charts', function () {
    var env = makeEnv();
    var store = env.injector.get('mnStoreService');
    // as mnUserRolesService.createPresetScenarios does before adding them
    ["scenarios", "groups", "charts"].forEach(function (name) {
      store.createStore(name, {keyPath: "id"});
    });
    env.service.doAddPresetScenario();
    var group = store.store("groups").share().filter(function (one) {
      return one.name === "Collections";
    })[0];
    ok(group, 'the preset has the collection group');
    var stats = group.charts.map(function (id) {
      return Object.keys(store.store("charts").get(id).stats)[0];
    });
    equal(JSON.stringify(stats), JSON.stringify([RECORDS, LAG]));
  }]
];

// Every stat path under a description tree, as "@section.name".
function describedPaths(tree, prefix) {
  return Object.keys(tree).reduce(function (acc, key) {
    var path = prefix ? prefix + "." + key : key;
    var node = tree[key];
    if (node && node.title) {
      acc.push(path);
    } else if (node && typeof node === "object") {
      acc = acc.concat(describedPaths(node, path));
    }
    return acc;
  }, []);
}
