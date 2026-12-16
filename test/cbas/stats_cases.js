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
// The per-collection charts are "@items" stats: the page's toolbar offers a
// collection, and the stats request carries it as database/scope/collection
// labels. These cases drive the real description module and the real
// mnStatisticsNewService; only $http and mnPoolDefault are stubbed.

import angular from "angular";

import statsDesc from "/ui/app/mn_admin/mn_statistics_description.js";
import mnStatisticsNewService from "/ui/app/mn_admin/mn_statistics_service.js";
import chartTemplate from "/ui/app/mn_admin/mn_statistics_chart_directive.html";
import statisticsTemplate from "/ui/app/mn_admin/mn_statistics.html";
import builderTemplate from "/ui/app/mn_admin/mn_statistics_chart_builder.html";
import {mnStatisticsNewChartBuilderController, mnFormatStatsSections}
  from "/ui/app/mn_admin/mn_statistics_chart_builder_controller.js";

import uiRouter from "@uirouter/angularjs";
import mnPermissions from "/ui/app/components/mn_permissions.js";
// registers the 'mnUserRolesService' module, which keeps the user's dashboards
import "/ui/app/mn_admin/mn_user_roles_service.js";

import {makeHttp} from "./stubs.js";
import {ok, equal} from "./assert.js";

const RECORDS = "@cbas-.@items.cbas_ingestion_collection_records_total";
const LAG = "@cbas-.@items.cbas_dcp_freshness_lag_seconds";
const SEQNO_LAG = "@cbas-.@items.cbas_collection_dcp_seqno_lag";
const INGESTED = "@cbas-.@items.cbas_ingestion_collection_items_ingested";
const TO_INGEST = "@cbas-.@items.cbas_ingestion_collection_items_to_ingest";
const COLLAPSES = "@cbas-.@items.cbas_collection_column_object_collapses_total";
const COLUMNS = "@cbas-.@items.cbas_collection_column_columns";
const SCHEMA_BYTES = "@cbas-.@items.cbas_collection_column_schema_bytes";
const COPIED_IN = "@cbas-.@items.cbas_collection_copy_documents_total";
const BYTES_COPIED_IN = "@cbas-.@items.cbas_collection_copy_bytes_total";
const LISTED = "@cbas-.@items.cbas_collection_external_files_listed_total";
const FILTERED = "@cbas-.@items.cbas_collection_external_files_filtered_total";
const CAPPED = "@cbas-.@items.cbas_collection_column_promotion_capped_total";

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

  // ------------------------------------------------------ custom dashboards

  ['a dashboard can be chosen, made, reset and given groups', function () {
    var live = liveMarkup(statisticsTemplate);
    ok(/ng-controller="mnScenarioDialogController as scenarioCtrl"/.test(live),
       'the dashboard picker is on the page');
    ok(/placeholder="new dashboard\.\.\."/.test(live), 'a dashboard can be made');
    ok(/ng-click="statisticsNewCtl\.resetDashboardConfiguration\(\);"/.test(live),
       'the dashboards can be reset');
    ok(/title="add chart group"/.test(live), 'a group can be added');
  }],

  ['making a dashboard does not need a bucket', function () {
    // the service ingests from links, so a cluster may have no bucket at all
    ok(!/rbac\.bucketNames/.test(liveMarkup(statisticsTemplate)),
       'nothing on the page waits on a bucket');
  }],

  ['a dashboard started from the preset is the user\'s to add charts to', function () {
    var env = makeEnv();
    var store = presetStore(env);
    var preset = store.store("scenarios").share()[0];
    env.service.copyScenario({name: "mine", desc: "", groups: []}, preset);
    var copy = store.store("scenarios").last();
    equal(copy.name, "mine");
    ok(!copy.preset, 'the copy is not a preset');
    equal(copy.groups.length, preset.groups.length, 'every group is copied');
    copy.groups.forEach(function (id) {
      var group = store.store("groups").get(id);
      ok(!group.preset, group.name + ' is not a preset');
      ok(preset.groups.indexOf(id) < 0, group.name + ' is a new group');
      group.charts.forEach(function (chartID) {
        ok(!store.store("charts").get(chartID).preset, 'a chart of ' + group.name);
      });
    });
    ok(/ng-show="!statisticsNewCtl\.getSelectedScenario\(\)\.preset"[\s\S]{0,600}Add a Chart/
         .test(liveMarkup(statisticsTemplate)),
       'Add a Chart shows on any dashboard but a preset');
  }],

  ['the chart builder offers System and Analytics, and no other service', function () {
    var builder = makeBuilder();
    equal(JSON.stringify(builder.tabs), '["@system","@cbas"]');
    equal(builder.tab, "@system", 'a new chart starts on System');
    equal(builder.tabLabel("@system"), "System");
    equal(builder.tabLabel("@cbas"), "Service", 'the service tab is not named for the product');
    ok(!/kvGroups|selectedKVFilters/.test(builderTemplate), 'no Data filters');
  }],

  ['a chart of a service no longer offered opens on System', function () {
    var builder = makeBuilder({stats: {"@kv-.ops": true}, size: "small",
                               specificStat: true, id: 1});
    equal(builder.tab, "@system");
  }],

  ['the chart builder leaves out stats the service no longer emits', function () {
    var builder = makeBuilder();
    RETIRED.forEach(function (path) {
      ok(describedAt(path), path + ' is still described, so a saved chart loads');
      ok(!builder.isOffered(path), path + ' is offered');
    });
    ["@cbas.cbas_disk_used_bytes", "@cbas.cbas_gc_time_seconds_total",
     "@cbas-.cbas_incoming_records_total", "@cbas-.cbas_failed_to_parse_records_total",
     RECORDS, "@system.sys_cpu_utilization_rate"].forEach(function (path) {
      ok(builder.isOffered(path), path + ' is not offered');
    });
  }],

  ['a chart that has a retired stat can still uncheck it', function () {
    var builder = makeBuilder({stats: {"@cbas.cbas_gc_time_milliseconds_total": true},
                               size: "small", specificStat: true, id: 1});
    ok(builder.isOffered("@cbas.cbas_gc_time_milliseconds_total"));
    equal(builder.tab, "@cbas");
  }],

  ['only the stats whose metrics are gone are retired', function () {
    var retired = describedPaths(statsDesc["7.6.4"].stats, "")
        .filter(statsDesc.isRetiredStat);
    equal(JSON.stringify(retired.sort()), JSON.stringify(RETIRED.slice().sort()));
  }],

  ['per-collection stats are offered as such', function () {
    ok(/\(per collection\)/.test(builderTemplate), 'labelled per collection');
    ok(!/\(per item\)/.test(builderTemplate), 'not per item');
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

  ['a picked link and bucket offer only the collections they feed', function () {
    // any other collection would narrow the per-collection charts to nothing
    var answer = [{data: [
      series({database: "travel", scope: "i", collection: "hotel", link: "travelLink", bucket: "travel", nodes: ["n1"]}),
      series({database: "travel", scope: "i", collection: "route", link: "travelLink", bucket: "beer", nodes: ["n1"]}),
      series({database: "ext", scope: "s", collection: "loaded", link: "extLink", nodes: ["n1"]}),
      series({database: "ext", scope: "s", collection: "loaded", link: "otherLink", nodes: ["n1"]})
    ]}, {data: []}];
    equal(statsDesc.cbasCollectionItems(answer).count, 3, 'no link: every collection');
    equal(JSON.stringify(statsDesc.cbasCollectionItems(answer, "travelLink").labels),
          '["All collections","travel.i.hotel","travel.i.route"]');
    equal(JSON.stringify(statsDesc.cbasCollectionItems(answer, "travelLink", "beer").labels),
          '["All collections","travel.i.route"]');
    equal(JSON.stringify(statsDesc.cbasCollectionItems(answer, "extLink").labels),
          '["All collections","ext.s.loaded"]', 'a collection copied into over two links shows on each');
    equal(statsDesc.cbasCollectionItems(answer, "idleLink").count, 0);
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
    env.service.getCbasCollectionItems("hour").then(function (series) {
      result = statsDesc.cbasCollectionItems(series);
    });
    env.digest();

    var request = env.requests.filter(function (config) {
      return config.url === '/pools/default/stats/range/';
    }).pop();
    ok(request, 'a stats/range request was sent');
    var name = request.data[0].metric.filter(function (one) { return one.label === "name"; })[0];
    equal(name.operator, "=~");
    // a collection only copied into, or only queried as external, is offered too
    ["cbas_ingestion_collection_records_total", "cbas_collection_copy_documents_total",
     "cbas_collection_copy_bytes_total", "cbas_collection_external_files_listed_total"].forEach(function (metric) {
       ok(new RegExp("^(" + name.value + ")$").test(metric), name.value + ' matches ' + metric);
     });
    equal(request.data[0].nodesAggregation, "none", 'per-node series keep their labels');
    ok(request.data[0].start <= -3600, 'the list covers the whole zoom, got ' + request.data[0].start);
    equal(labelsOf(request.data[1]).state, "excluded");

    ok(result, 'the options were produced');
    equal(result.count, 1);
    equal(result.labels[1], "s.c");
    equal(result.excluded, 2);
  }],

  ['the preset dashboard has the collection group with its charts', function () {
    var group = presetGroups()["Collections"];
    ok(group, 'the preset has the collection group');
    equal(JSON.stringify(group.map(function (chart) { return Object.keys(chart.stats); })),
          JSON.stringify([[RECORDS], [LAG], [SEQNO_LAG], [INGESTED, TO_INGEST],
                          [COLLAPSES], [COLUMNS], [SCHEMA_BYTES], [CAPPED], [COPIED_IN],
                          [BYTES_COPIED_IN], [LISTED, FILTERED]]));
  }],

  ['bytes copied into a collection are a rate, like its documents', function () {
    var item = statsDesc.encodeCbasCollectionItem("Default", "s", "c");
    [COPIED_IN, BYTES_COPIED_IN].forEach(function (stat) {
      var cfg = packFor(stat, item, "travel-sample")[0];
      equal(labelsOf(cfg).collection, "c", stat);
      equal(labelsOf(cfg).bucket, undefined, stat);
      equal(JSON.stringify(cfg.applyFunctions), '["irate","sum"]', stat);
      ok(describedAt(stat), stat + ' is described');
    });
  }],

  ['column collapses of a collection are a rate, and its schema the largest anywhere', function () {
    var item = statsDesc.encodeCbasCollectionItem("Default", "s", "c");
    var collapses = packFor(COLLAPSES, item, "travel-sample")[0];
    equal(labelsOf(collapses).bucket, undefined);
    equal(labelsOf(collapses).collection, "c");
    // summed over its triggers and partitions
    equal(JSON.stringify(collapses.applyFunctions), '["irate","sum"]');
    // a schema is as large as its largest partition; summing would add them
    [COLUMNS, SCHEMA_BYTES].forEach(function (stat) {
      var cfg = packFor(stat, item, "travel-sample")[0];
      equal(labelsOf(cfg).bucket, undefined, stat);
      equal(JSON.stringify(cfg.applyFunctions), '["max"]', stat);
      equal(cfg.nodesAggregation, "max", stat);
    });
  }],

  ['the new per-collection stats are summed and never filter the source bucket', function () {
    [SEQNO_LAG, INGESTED, TO_INGEST].forEach(function (stat) {
      var cfg = packFor(stat, statsDesc.encodeCbasCollectionItem("Default", "s", "c"),
                        "travel-sample")[0];
      var labels = labelsOf(cfg);
      equal(labels.bucket, undefined, stat);
      equal(labels.collection, "c", stat);
      equal(JSON.stringify(cfg.applyFunctions), '["sum"]', stat);
      equal(cfg.nodesAggregation, "sum", stat);
    });
  }],

  ['the ingestion target is not titled as a backlog', function () {
    // both lines read the same once a collection has caught up, which a
    // title saying "to ingest" makes look like work still outstanding
    equal(describedAt(TO_INGEST).title, "Source Items");
    ok(/Source Items/.test(describedAt(INGESTED).desc),
       'the ingested count names the target it counts up to');
  }],

  // ------------------------------------------------------- link and bucket

  ['the link picker lists each reporting link once, sorted, after "All links"', function () {
    var result = statsDesc.cbasLinkItems([{data: [
      series({name: "cbas_incoming_records_total", link: "zeta", bucket: "b1", nodes: ["n1"]}),
      series({name: "cbas_incoming_records_total", link: "alpha", bucket: "b1", nodes: ["n1"]}),
      series({name: "cbas_link_connected", link: "alpha", bucket: "b2", nodes: ["n2"]}),
      series({name: "cbas_incoming_records_total", nodes: ["n1"]})
    ]}], "");
    equal(JSON.stringify(result.links.values), '["","alpha","zeta"]');
    equal(result.links.labels[0], "All links");
    equal(result.links.count, 2);
    equal(result.buckets.count, 0, 'all links: no bucket to pick');
  }],

  ['the bucket picker offers only the chosen link\'s buckets', function () {
    var result = statsDesc.cbasLinkItems([{data: [
      series({name: "cbas_incoming_records_total", link: "remote", bucket: "orders", nodes: ["n1"]}),
      series({name: "cbas_incoming_records_total", link: "remote", bucket: "beer", nodes: ["n2"]}),
      series({name: "cbas_incoming_records_total", link: "other", bucket: "travel", nodes: ["n1"]})
    ]}], "remote");
    equal(JSON.stringify(result.buckets.values), '["","beer","orders"]');
    equal(result.buckets.labels[0], "All buckets");
  }],

  ['a link that reports no bucket has nothing to pick, and is still a link', function () {
    // a Kafka link has no bucket: its link-level series carry an empty one
    var result = statsDesc.cbasLinkItems([{data: [
      series({name: "cbas_stream_consumer_lag_records", link: "kafka", bucket: "", nodes: ["n1"]})
    ]}], "kafka");
    equal(result.links.count, 1);
    equal(result.buckets.count, 0);
  }],

  ['no answer at all is an empty link picker, not an error', function () {
    var result = statsDesc.cbasLinkItems(undefined, "x");
    equal(result.links.count, 0);
    equal(result.buckets.count, 0);
  }],

  ['every link the catalog holds is offered, with its type, and those seen since', function () {
    // cbas_link_info names each link whether or not it has been used; a link
    // dropped since still has data on the charts, so stays pickable
    var result = statsDesc.cbasLinkItems([{data: [
      series({name: "cbas_link_info", link: "idle", type: "s3", nodes: ["n1"]}),
      series({name: "cbas_link_info", link: "remote", type: "couchbase", nodes: ["n1"]}),
      series({name: "cbas_incoming_records_total", link: "remote", bucket: "b1", nodes: ["n2"]}),
      series({name: "cbas_link_copy_statements_total", link: "dropped", nodes: ["n1"]})
    ]}], "");
    equal(JSON.stringify(result.links.labels),
          '["All links","dropped","idle (Amazon S3)","remote (Couchbase)"]');
    equal(JSON.stringify(result.links.values), '["","dropped","idle","remote"]');
  }],

  ['the link picker asks for every metric that names a link', function () {
    var env = makeEnv();
    env.onHttp(function (config) {
      if (config.url !== '/pools/default/stats/range/') {
        return undefined;
      }
      return env.$q.resolve({data: [{data: [
        series({link: "l1", bucket: "b1", nodes: ["n1"]})]}]});
    });
    var result;
    env.service.getCbasLinkSeries("hour").then(function (series) {
      result = statsDesc.cbasLinkItems(series, "l1");
    });
    env.digest();

    var request = env.requests.filter(function (config) {
      return config.url === '/pools/default/stats/range/';
    }).pop();
    ok(request, 'a stats/range request was sent');
    var name = request.data[0].metric.filter(function (one) { return one.label === "name"; })[0];
    equal(name.operator, "=~");
    ["cbas_link_info", "cbas_link_connected", "cbas_stream_consumer_lag_records",
     "cbas_incoming_records_total", "cbas_link_copy_statements_total",
     "cbas_link_external_list_requests_total"].forEach(function (metric) {
       ok(new RegExp("^(" + name.value + ")$").test(metric), name.value + ' matches ' + metric);
     });
    equal(request.data[0].nodesAggregation, "none", 'per-node series keep their labels');
    ok(request.data[0].start <= -3600, 'the list covers the whole zoom');
    equal(result.links.count, 1);
    equal(result.buckets.count, 1);
  }],

  ['a chosen link filters a link-labelled chart, and a bucket narrows it', function () {
    var link = labelsOf(packLinked("@cbas-.cbas_incoming_records_total", "remote", ""));
    equal(link.link, "remote");
    equal(link.bucket, undefined, 'no bucket chosen: every bucket of the link');
    var both = labelsOf(packLinked("@cbas-.cbas_incoming_records_total", "remote", "orders"));
    equal(both.link, "remote");
    equal(both.bucket, "orders");
  }],

  ['a link-only metric takes the link and ignores the bucket', function () {
    var labels = labelsOf(packLinked("@cbas.cbas_link_dcp_freshness_lag_seconds", "remote", "orders"));
    equal(labels.link, "remote");
    equal(labels.bucket, undefined);
  }],

  ['a state of a link keeps its state label beside the link', function () {
    var labels = labelsOf(packLinked("@cbas.cbas_link_state_running", "remote", ""));
    equal(labels.name, "cbas_link_state");
    equal(labels.state, "running");
    equal(labels.link, "remote");
  }],

  ['a metric with no link label is left alone, or its chart would go blank', function () {
    var labels = labelsOf(packLinked("@cbas.cbas_gc_time_seconds_total", "remote", "orders"));
    equal(labels.link, undefined);
    equal(labels.bucket, undefined);
  }],

  ['"All links" adds nothing, even with a stale bucket', function () {
    var labels = labelsOf(packLinked("@cbas-.cbas_incoming_records_total", "", "orders"));
    equal(labels.link, undefined);
    equal(labels.bucket, undefined);
  }],

  ['a per-collection chart is narrowed by link as well as by collection', function () {
    var labels = labelsOf(packLinked(RECORDS, "remote", "orders",
                                     statsDesc.encodeCbasCollectionItem("Default", "s", "c")));
    equal(labels.collection, "c");
    equal(labels.link, "remote");
    equal(labels.bucket, "orders");
  }],

  ['the link-labelled metrics include those the issue names', function () {
    // the map is generated from analytics/etc/metrics_metadata.json; these
    // pin its two kinds: with the bucket, and with the link alone
    ["cbas_incoming_records_total", "cbas_incoming_bytes_total",
     "cbas_failed_to_parse_records_total", "cbas_dcp_seqno_lag", "cbas_link_connected",
     "cbas_stream_consumer_lag_records"].forEach(function (name) {
       equal(statsDesc.cbasLinkLabelled[name], true, name);
     });
    ["cbas_link_dcp_freshness_lag_seconds", "cbas_link_connect_failed_total",
     "cbas_link_copy_statements_total", "cbas_link_copy_documents_total",
     "cbas_link_copy_bytes_total",
     "cbas_link_external_files_listed_total", "cbas_link_external_files_filtered_total",
     "cbas_link_external_list_requests_total", "cbas_collection_copy_documents_total",
     "cbas_collection_copy_bytes_total", "cbas_collection_external_files_listed_total"].forEach(function (name) {
      equal(statsDesc.cbasLinkLabelled[name], false, name);
    });
    equal(statsDesc.cbasLinkLabelled.cbas_heap_memory_used_bytes, undefined);
  }],

  ['the Link, Bucket and Collection pickers are the page\'s, beside Nodes', function () {
    // one choice narrows every group's charts alike, so it lives on the page
    // and in its URL rather than in each group's header
    ["link", "bucket", "collection"].forEach(function (name) {
      ok(new RegExp('ng-model="statisticsNewCtl\\.cbasFilter\\.' + name + '"').test(statisticsTemplate),
         name + ' is the page\'s');
    });
    ok(!/mnStatsGroupsCtl\.items\.cbas/.test(statisticsTemplate), 'no group-level picker is left');
    ok(!/cbasLinkPicker/.test(statisticsTemplate), 'no group asks for one');
  }],

  ['the pickers show for the charts that take them, and say so on each', function () {
    var env = makeEnv();
    var pickers = function (stats) {
      return JSON.stringify(env.service.cbasChartPickers({stats: stats}));
    };
    equal(pickers({"@cbas-.cbas_incoming_records_total": true}), '{"link":true,"collection":false}');
    equal(pickers({"@cbas.cbas_link_copy_failed": true}), '{"link":true,"collection":false}');
    equal(pickers({[RECORDS]: true}), '{"link":true,"collection":true}');
    // the COPY time has no link label: picking a link leaves it, unbadged
    equal(pickers({"@cbas.cbas_copy_duration_p95": true}), '{"link":false,"collection":false}');
    equal(pickers({"@cbas.cbas_gc_time_seconds_total": true}), '{"link":false,"collection":false}');
    equal(pickers(undefined), '{"link":false,"collection":false}');
    ok(/mnStatsChartsCtl\.cbasPickers\(\)\.link/.test(statisticsTemplate), 'a narrowed chart is badged');
  }],

  ['each link-labelled metric names the link types it can have data for', function () {
    var applies = statsDesc.cbasLinkTypeApplies;
    ok(applies("cbas_dcp_seqno_lag", "couchbase") && !applies("cbas_dcp_seqno_lag", "kafka") &&
       !applies("cbas_dcp_seqno_lag", "s3"), 'DCP is Couchbase only');
    ok(applies("cbas_incoming_records_total", "kafka") && !applies("cbas_incoming_records_total", "gcs"),
       'any ingesting link takes records in');
    ok(applies("cbas_stream_consumer_lag_records", "kafka") &&
       !applies("cbas_stream_consumer_lag_records", "couchbase"), 'consumer lag is Kafka only');
    ok(applies("cbas_link_copy_statements_total", "azureblob") &&
       !applies("cbas_link_copy_statements_total", "couchbase") &&
       !applies("cbas_link_copy_statements_total", "kafka"), 'COPY is external stores only');
    ok(applies("cbas_dcp_seqno_lag", undefined), 'an unknown type, such as Local, applies everywhere');
    ok(applies("cbas_collection_column_columns", "s3"), 'a metric left out applies everywhere');
    // every mapped metric is link-labelled, or the map names a metric the
    // picker never narrows
    ["cbas_dcp_seqno_lag", "cbas_link_state", "cbas_stream_dead_letter_records_total",
     "cbas_collection_copy_documents_total", "cbas_collection_copy_bytes_total",
     "cbas_link_copy_bytes_total"].forEach(function (name) {
       ok(statsDesc.cbasLinkLabelled[name] !== undefined, name + ' is link-labelled');
     });
  }],

  ['a chart the picked link type can never fill says so instead', function () {
    var env = makeEnv();
    var na = function (stats, type) {
      return env.service.cbasChartNotApplicable({stats: stats}, type);
    };
    equal(na({"@cbas.cbas_dcp_seqno_lag": true}, "s3"), true);
    equal(na({"@cbas.cbas_dcp_seqno_lag": true}, "couchbase"), false);
    equal(na({"@cbas.cbas_link_copy_failed": true}, "couchbase"), true);
    equal(na({"@cbas.cbas_link_copy_failed": true}, "s3"), false);
    equal(na({"@cbas.cbas_dcp_seqno_lag": true}, undefined), false, 'no type known');
    // a stat the link does not narrow still has data to show
    equal(na({"@cbas.cbas_copy_duration_p95": true}, "couchbase"), false);
    equal(na({"@cbas.cbas_ingestion_blocked_seconds_total": true}, "s3"), false);
    equal(na({"@cbas.cbas_link_copy_failed": true, "@cbas.cbas_gc_time_seconds_total": true},
             "couchbase"), false, 'one stat that applies keeps the chart');
    equal(na({"@cbas.cbas_stream_consumer_lag_records": true,
              "@cbas.cbas_dcp_seqno_lag": true}, "kafka"), false, 'one of two applies');
    equal(na({[RECORDS]: true}, "s3"), true, 'per-collection ingestion too');
    var options = statsDesc.cbasLinkItems([{data: [
      series({name: "cbas_link_info", link: "ext", type: "s3", nodes: ["n1"]})]}], "ext");
    equal(options.types.ext, "s3");
    ok(/mnStatsChartsCtl\.cbasNotApplicable\(\)/.test(statisticsTemplate) &&
       /Not applicable to \{\{statisticsNewCtl\.cbasLinkTypeName\}\} links/.test(statisticsTemplate),
       'the page puts the notice in place of the chart');
  }],

  ['External Data charts COPY and listing by link', function () {
    var groups = presetGroups();
    ok(groups["External Data"], 'the preset has the group');
    var env = makeEnv();
    groups["External Data"].forEach(function (chart) {
      Object.keys(chart.stats).forEach(function (path) {
        ok(describedAt(path), path + ' is described');
      });
      var narrowed = env.service.cbasChartPickers(chart).link;
      equal(narrowed, !chart.stats["@cbas.cbas_copy_duration_p50"], Object.keys(chart.stats).join());
    });
    var failed = labelsOf(packLinked("@cbas.cbas_link_copy_failed", "extLink", "orders"));
    equal(failed.name, "cbas_link_copy_statements_total");
    equal(failed.result, "failure");
    equal(failed.link, "extLink");
    equal(failed.bucket, undefined, 'these have no bucket');
    var into = labelsOf(packLinked("@cbas.cbas_link_copy_from_succeeded", "extLink", ""));
    equal(into.direction, "from");
    equal(into.result, "success");
    // bytes, like documents, by direction and link
    ["from", "to"].forEach(function (direction) {
      var bytes = labelsOf(packLinked("@cbas.cbas_link_copy_bytes_" + direction, "extLink", ""));
      equal(bytes.name, "cbas_link_copy_bytes_total");
      equal(bytes.direction, direction);
      equal(bytes.link, "extLink");
      ok(groups["External Data"].some(function (chart) {
        return chart.stats["@cbas.cbas_link_copy_bytes_" + direction];
      }), 'External Data charts bytes copied ' + direction);
    });
    var duration = packLinked("@cbas.cbas_copy_duration_p95", "extLink", "");
    equal(labelsOf(duration).name, "cbas_copy_duration_seconds_bucket");
    equal(labelsOf(duration).link, undefined, 'the COPY time is left alone');
  }],

  ['a chart given no link is not narrowed, whatever another group picked', function () {
    var labels = labelsOf(packLinked("@cbas-.cbas_incoming_records_total"));
    equal(labels.link, undefined);
    equal(labels.bucket, undefined);
  }],

  ['Ingestion holds the per-link charts, Kafka included, and both have the totals', function () {
    var groups = presetGroups();
    var stats = function (name) {
      return groups[name].reduce(function (acc, chart) {
        return acc.concat(Object.keys(chart.stats));
      }, []);
    };
    ["@cbas-.cbas_incoming_records_total", "@cbas-.cbas_failed_to_parse_records_total",
     "@cbas.cbas_stream_consumer_lag_records", "@cbas.cbas_stream_dead_letter_records_total",
     "@cbas.cbas_ingestion_blocked_seconds_total"].forEach(function (path) {
       ok(stats("Ingestion").indexOf(path) >= 0, 'Ingestion has ' + path);
     });
    ["@cbas-.cbas_incoming_records_total",
     "@cbas-.cbas_failed_to_parse_records_total"].forEach(function (path) {
       ok(stats("Cluster Overview").indexOf(path) >= 0, "Cluster Overview still has " + path);
     });
    equal(groups["Kafka Links"], undefined, 'no separate Kafka group');
  }],

  // --------------------------------------------------------- MB-75717 groups

  ['every preset chart names a stat the description has', function () {
    // a chart whose stat is not described is dropped when the query is built,
    // and shows nothing: how Heap Used and the I/O rates went dark, and how
    // CPU and RAM did under their 6.5 names, which only Reset upgraded
    var groups = presetGroups();
    var checked = 0;
    Object.keys(groups).forEach(function (name) {
      groups[name].forEach(function (chart) {
        Object.keys(chart.stats).forEach(function (path) {
          if (!/^@cbas|^@system|cbas$/.test(path)) {
            return;
          }
          ok(describedAt(path), name + ': ' + path + ' is not in the 7.6.4 description');
          checked += 1;
        });
      });
    });
    ok(checked > 40, 'expected the Analytics groups, checked ' + checked);
  }],

  ['the preset has a group for each area of the service', function () {
    var groups = presetGroups();
    ["Cluster Overview", "Node Overview",
     "Requests", "Jobs and Memory", "Ingestion", "External Data",
     "Collections", "Storage",
     "Blob Storage", "Network", "USING AI and Functions",
     "Catalog and Configuration"].forEach(function (name) {
      ok(groups[name] && groups[name].length, name + ' is in the preset');
    });
    // the console is the product, so a group name need not repeat it
    Object.keys(groups).forEach(function (name) {
      ok(!/operational insights|columnar/i.test(name), name + ' names the product');
    });
  }],

  ['the service state leads the Cluster Overview group', function () {
    var groups = presetGroups();
    var first = groups["Cluster Overview"].slice(0, 2).map(function (chart) {
      return Object.keys(chart.stats).join();
    });
    equal(JSON.stringify(first),
          JSON.stringify(["@cbas.cbas_cluster_state_active",
                          "@cbas.cbas_cluster_state_transitions_total"]));
  }],

  ['Cluster Overview charts the whole cluster, and Node Overview each node', function () {
    var groups = presetGroups();
    groups["Cluster Overview"].forEach(function (chart) {
      ok(!chart.specificStat, Object.keys(chart.stats).join() + ' is one line for the cluster');
    });
    groups["Node Overview"].forEach(function (chart) {
      equal(Object.keys(chart.stats).length, 1);
      ok(chart.specificStat, Object.keys(chart.stats)[0] + ' is a line per node');
    });
    equal(JSON.stringify(groups["Node Overview"].map(function (chart) {
      return Object.keys(chart.stats)[0];
    })), JSON.stringify(["@system.sys_cpu_utilization_rate", "@system.sys_mem_actual_free",
                         "@system.sys_swap_used", "@cbas.cbas_heap_memory_used_bytes", "@cbas.cbas_system_load_average",
                         "@cbas.cbas_disk_used_bytes", "@cbas.cbas_pending_merge_ops"]));
    equal(groups["Node Resources"], undefined);
    // :8091 REST traffic says little about a service its clients reach elsewhere
    Object.keys(groups).forEach(function (name) {
      groups[name].forEach(function (chart) {
        ok(!chart.stats["@system.rest_requests"], name + ' charts the REST request rate');
      });
    });
  }],

  ['the preset is two dashboards: Overview, then Service Details', function () {
    var store = presetStoreOf();
    var scenarios = store.store("scenarios").share();
    equal(JSON.stringify(scenarios.map(function (one) { return one.name; })),
          JSON.stringify(["Overview", "Service Details"]));
    // the dashboard route opens the scenario carrying this uiid
    equal(scenarios[0].uiid, "mn-cluster-overview");
    var groupNames = function (scenario) {
      return scenario.groups.map(function (id) { return store.store("groups").get(id).name; });
    };
    equal(JSON.stringify(groupNames(scenarios[0])),
          JSON.stringify(["Cluster Overview", "Node Overview"]));
    equal(JSON.stringify(groupNames(scenarios[1])),
          JSON.stringify(["Requests", "Jobs and Memory", "Ingestion", "External Data",
                          "Collections", "Storage", "Blob Storage", "Network",
                          "USING AI and Functions", "Catalog and Configuration"]));
    scenarios.forEach(function (one) { ok(one.preset, one.name + ' is a preset'); });
  }],

  ['Service Details has each Overview chart of an area in that area, once', function () {
    // each section of Service Details is complete: what Overview shows of an
    // area, drawn the same way, is in its section too. The cluster state and
    // the machines' resources are Overview's alone, as the server keeps Node
    // Resources out of All Services
    var store = presetStoreOf();
    var scenarios = store.store("scenarios").share();
    var chartsOf = function (scenario) {
      return scenario.groups.reduce(function (acc, groupID) {
        var group = store.store("groups").get(groupID);
        return acc.concat(group.charts.map(function (chartID) {
          var chart = store.store("charts").get(chartID);
          return {group: group.name,
                  key: Object.keys(chart.stats).sort().join() + (chart.specificStat ? ' per node' : ' total')};
        }));
      }, []);
    };
    var seen = {};
    chartsOf(scenarios[1]).forEach(function (one) {
      ok(!seen[one.key], one.key + ' is in ' + one.group + ' and ' + seen[one.key]);
      seen[one.key] = one.group;
    });
    var overviewOnly = /cbas_cluster_state_|^@system\.sys_|cbas_system_load_average/;
    var overview = chartsOf(scenarios[0]);
    equal(overview.length, 19);
    equal(overview.filter(function (one) { return overviewOnly.test(one.key); }).length, 6);
    overview.forEach(function (one) {
      if (overviewOnly.test(one.key)) {
        ok(!seen[one.key], one.key + ' is Overview\'s alone, but is in ' + seen[one.key]);
      } else {
        ok(seen[one.key], one.group + ' chart ' + one.key + ' is not in Service Details');
      }
    });
  }],

  ['the groups that open by default are the overviews and Requests', function () {
    // the dashboard route opens the groups carrying these uiids
    var groups = presetGroupRecords();
    equal(groups["Cluster Overview"].uiid, "mn-cluster-overview-group");
    equal(groups["Node Overview"].uiid, "mn-node-overview-group");
    equal(groups["Requests"].uiid, "mn-service-details-group");
    ["Jobs and Memory", "Ingestion", "External Data", "Collections", "Storage",
     "Blob Storage"].forEach(function (name) {
      equal(groups[name].uiid, undefined, name + ' opens collapsed');
    });
  }],

  ['a profile with the old preset gets the new one, and keeps the user\'s own', function () {
    var env = makeProfileEnv({
      version: 0x76000,
      scenarios: [{id: "old", name: "Cluster Overview", preset: true, groups: ["oldg"]},
                  {id: "mine", name: "Mine", groups: ["myg"]}],
      groups: [{id: "oldg", name: "Service Overview", preset: true, charts: ["oldc"]},
               {id: "myg", name: "My Group", charts: ["myc"]}],
      charts: [{id: "oldc", preset: true, stats: {"@cbas.cbas_thread_count": true}},
               {id: "myc", stats: {"@cbas.cbas_gc_time_seconds_total": true}}]
    });
    var settled = env.settle(env.service.getUserProfile());
    ok(!settled.error, 'loads: ' + settled.error);
    var saved = env.saved();
    equal(saved.presetVersion, env.stats.presetVersion);
    equal(saved.version, 0x76000, 'the stat-name version is left alone');
    equal(JSON.stringify(saved.scenarios.map(function (one) { return one.name; })),
          JSON.stringify(["Overview", "Service Details", "Mine"]));
    ok(!saved.groups.some(function (one) { return one.id == "oldg"; }), 'the old group is gone');
    ok(!saved.charts.some(function (one) { return one.id == "oldc"; }), 'the old chart is gone');
    ok(saved.groups.some(function (one) { return one.id == "myg"; }), 'the user\'s group is kept');
    ok(saved.charts.some(function (one) { return one.id == "myc"; }), 'the user\'s chart is kept');
    equal(env.puts(), 1);
  }],

  ['a profile with the current preset is not rewritten', function () {
    var env = makeProfileEnv(null);
    env.settle(env.service.getUserProfile());
    var puts = env.puts();
    ok(puts >= 1, 'a new profile is saved');
    equal(env.saved().presetVersion, env.stats.presetVersion, 'saved with the preset version');
    env.settle(env.service.getUserProfile());
    equal(env.puts(), puts, 'loading it again writes nothing');
  }],

  ['a profile saved by a newer console is left alone', function () {
    // an older page left open across an upgrade polls the profile too
    var env = makeProfileEnv({version: 0x76000, presetVersion: 1e6,
                              scenarios: [{id: "newer", name: "Newer", preset: true, groups: []}],
                              groups: [], charts: []});
    var settled = env.settle(env.service.getUserProfile());
    ok(!settled.error, 'loads: ' + settled.error);
    equal(env.puts(), 0);
    equal(env.saved().scenarios[0].id, "newer");
  }],

  ['Reset saves the preset version', function () {
    // the page has loaded the profile before its Reset button can be pressed
    var env = makeProfileEnv(null);
    env.settle(env.service.getUserProfile());
    var puts = env.puts();
    var settled = env.settle(env.service.resetDashboard());
    ok(!settled.error, 'resets: ' + settled.error);
    equal(env.puts(), puts + 1);
    equal(env.saved().presetVersion, env.stats.presetVersion);
    equal(JSON.stringify(env.saved().scenarios.map(function (one) { return one.name; })),
          JSON.stringify(["Overview", "Service Details"]));
  }],

  ['the charts that showed nothing point at metrics the service exports', function () {
    var groups = presetGroups();
    var stats = Object.keys(groups).reduce(function (acc, name) {
      return groups[name].reduce(function (acc, chart) {
        return acc.concat(Object.keys(chart.stats));
      }, acc);
    }, []);
    ["@cbas.cbas_heap_used", "@cbas.cbas_io_reads", "@cbas.cbas_io_writes",
     "@cbas-.cbas/failed_at_parser_records_count_total",
     "@cbas.cbas_http_requests_failed_400_total"].forEach(function (gone) {
      ok(stats.indexOf(gone) < 0, gone + ' is still charted');
    });
    ["@cbas.cbas_heap_memory_used_bytes", "@cbas.cbas_io_reads_total",
     "@cbas.cbas_io_writes_total", "@cbas.cbas_http_requests_failed_total"].forEach(function (stat) {
      ok(stats.indexOf(stat) >= 0, stat + ' is charted');
    });
  }],

  ['every described Analytics stat has a title, unit and description', function () {
    var cbas = statsDesc["7.6.4"].stats["@cbas"];
    Object.keys(cbas).forEach(function (name) {
      var desc = cbas[name];
      ok(desc.title && desc.unit && desc.desc, name + ' has title, unit and desc');
      ok(!/columnar/i.test(desc.title + desc.desc), name + ' names the product by an old name');
    });
  }],

  ['no default chart plots a counter as it accumulates', function () {
    // a _total only ever climbs; a chart of one says nothing until it is a rate
    var groups = presetGroups();
    Object.keys(groups).forEach(function (group) {
      groups[group].forEach(function (chart) {
        Object.keys(chart.stats).filter(function (path) {
          return /^@cbas/.test(path) && /_total$/.test(path);
        }).forEach(function (path) {
          ok(/rate|increase/.test(JSON.stringify(describedAt(path).applyFunctions || [])),
             path + ' in ' + group + ' is charted without a rate');
          ok(/\/sec$/.test(describedAt(path).unit), path + ' is not titled as a rate');
        });
      });
    });
  }],

  ['requests are charted as rates, and I/O in the bytes the service counts', function () {
    [["@cbas.cbas_requests_total", "Request Rate", "number/sec"],
     ["@cbas.cbas_http_requests_total", "HTTP Request Rate", "number/sec"],
     // /proc/self/io read_bytes and write_bytes, whatever the metric's help says
     ["@cbas.cbas_io_reads_total", "Disk Read Rate", "bytes/sec"],
     ["@cbas.cbas_io_writes_total", "Disk Write Rate", "bytes/sec"]].forEach(function (c) {
      var desc = describedAt(c[0]);
      equal(desc.title, c[1]);
      equal(desc.unit, c[2]);
      equal(JSON.stringify(packOne(c[0]).applyFunctions), '["irate"]', c[0]);
    });
  }],

  ['incoming records are named for what they are, not as bucket operations', function () {
    var desc = describedAt("@cbas-.cbas_incoming_records_total");
    equal(desc.title, "Incoming Record Rate");
    ok(!/bucket|gets|sets/i.test(desc.desc), 'the description still speaks of a bucket');
  }],

  ['no default chart repeats the product name in its description', function () {
    var groups = presetGroups();
    Object.keys(groups).forEach(function (group) {
      groups[group].forEach(function (chart) {
        // the @system charts go by older names, which the page maps
        Object.keys(chart.stats).filter(function (path) {
          return /^@cbas/.test(path);
        }).forEach(function (path) {
          ok(!/Operational Insights/.test(describedAt(path).desc),
             path + ' names the product in its description');
        });
      });
    });
  }],

  ['the sum of LSM components and the largest partition have a chart each', function () {
    var storage = presetGroups()["Storage"].map(function (chart) {
      return Object.keys(chart.stats);
    });
    [["@cbas.cbas_lsm_disk_components"], ["@cbas.cbas_lsm_disk_components_max"]].forEach(function (one) {
      ok(storage.some(function (stats) {
        return JSON.stringify(stats) == JSON.stringify(one);
      }), one[0] + ' has no chart of its own');
    });
  }],

  ['a histogram is a quantile of each node, and the worst node across the cluster', function () {
    var cfg = packOne("@cbas.cbas_request_duration_p95");
    equal(labelsOf(cfg).name, "cbas_request_duration_seconds_bucket");
    // ns_server turns the sum into "sum by (le)" because a quantile follows
    equal(JSON.stringify(cfg.applyFunctions), '["rate","sum","p95"]');
    equal(cfg.nodesAggregation, "max");
    // one node chosen: the same quantile, of that node only
    var one = packOne("@cbas.cbas_request_duration_p95", "n1:8091");
    equal(JSON.stringify(one.applyFunctions), '["rate","sum","p95"]');
    equal(one.nodesAggregation, undefined);
  }],

  ['a labelled counter is summed over its labels into one rate', function () {
    ["@cbas.cbas_requests_rejected_total", "@cbas.cbas_ingestion_reconnects_total",
     "@cbas.cbas_remote_storage_request_errors_total",
     "@cbas.cbas_stream_dead_letter_records_total",
     "@cbas.cbas_http_requests_failed_total"].forEach(function (stat) {
      equal(JSON.stringify(packOne(stat).applyFunctions), '["irate","sum"]', stat);
    });
  }],

  ['a state is one label value of the state gauge', function () {
    var active = packOne("@cbas.cbas_cluster_state_active");
    equal(labelsOf(active).name, "cbas_cluster_state");
    equal(labelsOf(active).state, "active");
    equal(active.nodesAggregation, "max", 'every node reports the controller\'s state');
    var failed = labelsOf(packOne("@cbas.cbas_link_state_temporarily_failed"));
    equal(failed.name, "cbas_link_state");
    equal(failed.state, "temporarily_failed");
  }],

  ['client families that cover several clients match by pattern', function () {
    var java = packOne("@cbas.cbas_client_requests_java").metric.filter(function (one) {
      return one.label === "client";
    })[0];
    equal(java.value, "java-.*");
    equal(java.operator, "=~");
    var dotnet = packOne("@cbas.cbas_client_requests_dotnet").metric.filter(function (one) {
      return one.label === "client";
    })[0];
    equal(dotnet.value, "dotnet");
    equal(dotnet.operator, undefined, 'a single family is an exact match');
  }],

  ['network traffic is split by direction, and by channel matched by pattern', function () {
    var labelOf = function (cfg, label) {
      return cfg.metric.filter(function (one) { return one.label === label; })[0];
    };
    [["@cbas.cbas_network_internode_sent", "sent", ["data", "result", "messaging", "ipc"]],
     ["@cbas.cbas_network_internode_received", "received", ["data", "result", "messaging", "ipc"]],
     ["@cbas.cbas_network_external_sent", "sent", ["remote_storage", "external_storage", "dcp", "kafka"]],
     ["@cbas.cbas_network_external_received", "received", ["remote_storage", "external_storage", "dcp", "kafka"]]
    ].forEach(function (c) {
      var cfg = packOne(c[0]);
      equal(labelsOf(cfg).name, "cbas_network_bytes_total", c[0]);
      equal(labelsOf(cfg).direction, c[1], c[0]);
      var channel = labelOf(cfg, "channel");
      equal(channel.operator, "=~", c[0] + ' matches its channels by pattern');
      ["data", "result", "messaging", "ipc", "remote_storage", "external_storage", "dcp", "kafka"]
        .forEach(function (one) {
          equal(new RegExp("^(" + channel.value + ")$").test(one), c[2].indexOf(one) >= 0,
                c[0] + ' and channel ' + one);
        });
      // between nodes only: a node's traffic with its own process is not
      var peer = labelOf(cfg, "peer");
      if (/internode/.test(c[0])) {
        equal(peer.value, "self", c[0]);
        equal(peer.operator, "!=", c[0] + ' leaves out the same-process traffic');
      } else {
        equal(peer, undefined, c[0] + ' leaving the cluster has no peer to filter');
      }
      // the peer label is summed away into one rate per node
      equal(JSON.stringify(cfg.applyFunctions), '["irate","sum"]', c[0]);
      equal(describedAt(c[0]).unit, "bytes/sec", c[0]);
    });
    var dcp = packOne("@cbas.cbas_network_dcp");
    equal(labelOf(dcp, "channel").value, "dcp");
    equal(labelOf(dcp, "channel").operator, undefined, 'one channel is an exact match');
    equal(labelsOf(dcp).direction, undefined, 'both directions');
    ["data", "result", "messaging", "ipc"].forEach(function (one) {
      var peer = labelOf(packOne("@cbas.cbas_network_" + one), "peer");
      equal(peer.value + peer.operator, "self!=", one + ' is between nodes only');
    });
    equal(labelOf(dcp, "peer"), undefined);
  }],

  ["a node's traffic with its own process is a self line beside each direction", function () {
    var labelOf = function (cfg, label) {
      return cfg.metric.filter(function (one) { return one.label === label; })[0];
    };
    ["sent", "received"].forEach(function (direction) {
      var self = packOne("@cbas.cbas_network_self_" + direction);
      equal(labelsOf(self).name, "cbas_network_bytes_total");
      equal(labelOf(self, "peer").value, "self", direction);
      equal(labelOf(self, "peer").operator, undefined, direction + ' is only the same-process traffic');
      equal(labelsOf(self).direction, direction);
      equal(labelOf(self, "channel"), undefined, direction + ' over every channel');
      equal(JSON.stringify(self.applyFunctions), '["irate","sum"]', direction);
    });
    var network = presetGroups()["Network"].map(function (chart) {
      return Object.keys(chart.stats).join();
    });
    ok(network.indexOf("@cbas.cbas_network_internode_sent,@cbas.cbas_network_self_sent") >= 0,
       'sent to other nodes and to self on one chart');
    ok(network.indexOf("@cbas.cbas_network_internode_received,@cbas.cbas_network_self_received") >= 0,
       'received from other nodes and from self on one chart');
  }],

  ['USING AI tokens are split by kind, and its calls are a quantile', function () {
    equal(labelsOf(packOne("@cbas.cbas_using_ai_tokens_prompt")).kind, "prompt");
    equal(labelsOf(packOne("@cbas.cbas_using_ai_tokens_completion")).kind, "completion");
    [["@cbas.cbas_using_ai_call_p95", "cbas_using_ai_call_seconds_bucket"],
     ["@cbas.cbas_http_function_call_p95", "cbas_http_function_call_duration_seconds_bucket"],
     ["@cbas.cbas_ingestion_status_request_p95", "cbas_ingestion_status_request_seconds_bucket"],
     ["@cbas.cbas_ingestion_status_response_bytes_p95", "cbas_ingestion_status_response_bytes_bucket"]
    ].forEach(function (c) {
      var cfg = packOne(c[0]);
      equal(labelsOf(cfg).name, c[1]);
      equal(JSON.stringify(cfg.applyFunctions), '["rate","sum","p95"]', c[0]);
    });
  }],

  ['the catalog and owed restarts are summed over their labels', function () {
    ["@cbas.cbas_links", "@cbas.cbas_collections", "@cbas.cbas_indexes",
     "@cbas.cbas_views", "@cbas.cbas_udf_libraries",
     "@cbas.cbas_config_restart_pending"].forEach(function (stat) {
      equal(JSON.stringify(packOne(stat).applyFunctions), '["sum"]', stat);
    });
    ["@cbas.cbas_spill_write_bytes_total", "@cbas.cbas_spill_files_created_total",
     "@cbas.cbas_using_ai_calls_refused_total", "@cbas.cbas_http_function_calls_failed_total",
     "@cbas.cbas_config_live_apply_failures_total",
     "@cbas.cbas_ingestion_status_requests_total"].forEach(function (stat) {
      equal(JSON.stringify(packOne(stat).applyFunctions), '["irate","sum"]', stat);
    });
    equal(JSON.stringify(packOne(CAPPED).applyFunctions), '["irate","sum"]');
  }],

  ['column storage is charted under Storage and Requests', function () {
    var groups = presetGroups();
    var charted = function (name) {
      return groups[name].reduce(function (acc, chart) {
        return acc.concat(Object.keys(chart.stats));
      }, []);
    };
    ["@cbas.cbas_column_collapses_rate", "@cbas.cbas_column_keys_promoted_total",
     "@cbas.cbas_column_columns_max", "@cbas.cbas_column_schema_max_bytes",
     "@cbas.cbas_column_transform_seconds_total"].forEach(function (stat) {
      ok(charted("Storage").indexOf(stat) >= 0, stat + ' is in Storage');
    });
    ["@cbas.cbas_column_mega_leaf_nodes_skipped_min_max",
     "@cbas.cbas_column_pages_skipped"].forEach(function (stat) {
      ok(charted("Requests").indexOf(stat) >= 0, stat + ' is in Requests');
    });
  }],

  ['each collapse trigger and scan result is one label value, as a rate', function () {
    [["@cbas.cbas_column_collapses_wide_window", "cbas_column_object_collapses_total",
      "trigger", "wide_window"],
     ["@cbas.cbas_column_collapses_growing_children", "cbas_column_object_collapses_total",
      "trigger", "growing_children"],
     ["@cbas.cbas_column_mega_leaf_nodes_skipped_value_filter",
      "cbas_column_query_mega_leaf_nodes_total", "result", "skipped_value_filter"],
     ["@cbas.cbas_column_pages_read", "cbas_column_query_pages_total", "result", "read"]
    ].forEach(function (c) {
      var cfg = packOne(c[0]);
      equal(labelsOf(cfg).name, c[1], c[0]);
      equal(labelsOf(cfg)[c[2]], c[3], c[0]);
      equal(JSON.stringify(cfg.applyFunctions), '["irate","sum"]', c[0]);
    });
  }],

  ['schema size is the most on any node, not the sum', function () {
    ["@cbas.cbas_column_columns_max", "@cbas.cbas_column_collapsed_objects_max",
     "@cbas.cbas_column_schema_max_bytes"].forEach(function (stat) {
      equal(packOne(stat).nodesAggregation, "max", stat);
    });
  }],

  ['per-node views of a link are maxed, not summed', function () {
    // every node ingests each collection, so summing would count it per node
    equal(packOne("@cbas.cbas_link_dcp_freshness_lag_seconds").nodesAggregation, "max");
    equal(packOne("@cbas.cbas_link_dcp_freshness_collections_behind").nodesAggregation, "max");
    equal(packOne("@cbas.cbas_dcp_seqno_lag").nodesAggregation, "sum");
  }]
];

// The stats the chart builder must not offer: their metrics are gone.
const RETIRED = [
  "@cbas.cbas_gc_time_milliseconds_total",
  "@cbas.cbas_disk_used_bytes_total",
  "@cbas-.cbas_incoming_records_count",
  "@cbas-.cbas_failed_to_parse_records_count",
  "@cbas-.cbas_incoming_records_count_total",
  "@cbas-.cbas_failed_to_parse_records_count_total"
];

// Markup as rendered: this fork disables a control by commenting it out.
function liveMarkup(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

// A store holding the preset dashboard, as a first visit leaves it.
function presetStore(env) {
  var store = env.injector.get('mnStoreService');
  ["scenarios", "groups", "charts"].forEach(function (name) {
    store.createStore(name, {keyPath: "id"});
  });
  env.service.doAddPresetScenario();
  return store;
}

// The chart builder's controller, for a new chart or for editing one.
function makeBuilder(chart) {
  var env = makeEnv();
  var store = presetStore(env);
  var scenario = store.store("scenarios").share()[0];
  var group = store.store("groups").get(scenario.groups[0]);
  return env.injector.get('$controller')(mnStatisticsNewChartBuilderController, {
    $scope: env.injector.get('$rootScope').$new(),
    chart: chart,
    group: group,
    scenario: scenario,
    $uibModalInstance: {close: function () {}},
    mnFormatStatsSectionsFilter: mnFormatStatsSections(),
    mnFormatServicesFilter: function (name) { return name; },
    mnUserRolesService: {saveDashboard: function () { return env.$q.resolve(); }}
  });
}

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

function describedAt(path) {
  return path.split(".").reduce(function (acc, key) {
    return acc && acc[key];
  }, statsDesc["7.6.4"].stats);
}

function packLinked(stat, link, bucket, item) {
  var env = makeEnv();
  return env.service.packStatsConfig({
    node: "all",
    zoom: "minute",
    stats: {[stat]: true},
    items: {cbas: item, cbasLink: link, cbasBucket: bucket},
    specificStat: false
  })[0];
}

function packOne(stat, node) {
  var env = makeEnv();
  return env.service.packStatsConfig({
    node: node || "all",
    zoom: "minute",
    stats: {[stat]: true},
    items: {},
    specificStat: false
  })[0];
}

// The stores after the preset is added, as a new profile has them.
function presetStoreOf() {
  var env = makeEnv();
  var store = env.injector.get('mnStoreService');
  ["scenarios", "groups", "charts"].forEach(function (name) {
    store.createStore(name, {keyPath: "id"});
  });
  env.service.doAddPresetScenario();
  return store;
}

// mnUserRolesService over a profile endpoint that keeps what is PUT; null
// for a user with no profile yet. The cluster reports no compat level, so
// none of the stat-name upgrades runs.
function makeProfileEnv(profile) {
  var stored = profile && JSON.stringify(profile);
  var puts = 0;
  var moduleName = 'statsProfileEnv' + (counter += 1);
  angular.module(moduleName, [])
    .config(['$provide', function ($provide) {
      $provide.value('$rootElement', angular.element(document.createElement('div')));
      $provide.factory('$http', ['$q', function ($q) {
        return makeHttp($q, {handler: function (config) {
          if (config.url != "/settings/rbac/profiles/@self") {
            return undefined;
          }
          if (config.method == "PUT") {
            puts += 1;
            stored = config.data;
            return $q.resolve({data: {}});
          }
          return stored ? $q.resolve({data: JSON.parse(stored)}) :
            $q.reject({status: 404});
        }});
      }]);
      $provide.factory('mnPoolDefault', ['$q', function ($q) {
        var poolDefault = {compat: {}, versions: {"65": 0x65000}};
        return {export: {compat: {}}, get: function () { return $q.resolve(poolDefault); }};
      }]);
    }]);
  var injector = angular.injector(['ng', uiRouter, mnPermissions, 'mnUserRolesService', moduleName]);
  var $rootScope = injector.get('$rootScope');
  return {
    service: injector.get('mnUserRolesService'),
    stats: injector.get('mnStatisticsNewService'),
    saved: function () { return JSON.parse(stored); },
    puts: function () { return puts; },
    settle: function (promise) {
      var settled = {};
      promise.then(function (value) { settled.value = value; },
                   function (error) { settled.error = error; });
      $rootScope.$digest();
      return settled;
    }
  };
}

// The preset group records by name.
function presetGroupRecords() {
  var env = makeEnv();
  var store = env.injector.get('mnStoreService');
  ["scenarios", "groups", "charts"].forEach(function (name) {
    store.createStore(name, {keyPath: "id"});
  });
  env.service.doAddPresetScenario();
  return store.store("groups").share().reduce(function (acc, group) {
    acc[group.name] = group;
    return acc;
  }, {});
}

// The preset groups by name, each as its list of chart objects.
function presetGroups() {
  var env = makeEnv();
  var store = env.injector.get('mnStoreService');
  // as mnUserRolesService.createPresetScenarios does before adding them
  ["scenarios", "groups", "charts"].forEach(function (name) {
    store.createStore(name, {keyPath: "id"});
  });
  env.service.doAddPresetScenario();
  return store.store("groups").share().reduce(function (acc, group) {
    acc[group.name] = group.charts.map(function (id) {
      return store.store("charts").get(id);
    });
    return acc;
  }, {});
}
