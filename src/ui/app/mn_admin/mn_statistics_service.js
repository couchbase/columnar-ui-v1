/*
Copyright 2020-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

import angular from "angular";
import _ from "lodash";
import {timeFormat} from "d3-time-format";
import {timeMinute,
        timeHour,
        timeDay,
        timeMonth,
        timeYear} from "d3-time";

import mnPoll from "../components/mn_poll.js";
import mnStoreService from "../components/mn_store_service.js";
import mnPoolDefault from "../components/mn_pool_default.js";
import mnPermissions from "../components/mn_pool_default.js";

import mnServersService from "./mn_servers_service.js"
import mnStatisticsDescriptionService from "./mn_statistics_description_service.js";
import mnStatisticsDescription from "./mn_statistics_description.js";

export default "mnStatisticsNewService";

//Bump when presetScenario() changes: a profile saved with an older version
//has its preset dashboards replaced on load, and keeps the user's own.
const PRESET_VERSION = 6;

angular
  .module('mnStatisticsNewService', [
    mnServersService,
    mnPoll,
    mnStatisticsDescriptionService,
    mnStoreService,
    mnPoolDefault,
    mnPermissions
  ])
  .factory('mnStatisticsNewService', ["$http", "mnServersService", "mnPoller", "$rootScope", "mnStatisticsDescriptionService", "mnStoreService", "mnPoolDefault", "mnPermissions", mnStatisticsNewServiceFactory]);

function mnStatisticsNewServiceFactory($http, mnServersService, mnPoller, $rootScope, mnStatisticsDescriptionService, mnStoreService, mnPoolDefault, mnPermissions) {
  var rootScope = $rootScope.$new();

  var formatSecond = timeFormat("%-I:%M:%S%p");
  var formatMinute = timeFormat("%-I:%M%p");
  var formatHour = timeFormat("%-I%p");
  var formatDayMonth = timeFormat("%b %-d");
  var formatYear = timeFormat("%Y");

  var mnStatisticsNewService = {
    prepareNodesList: prepareNodesList,
    export: {
      scenario: {}
    },
    descriptionPathsToStatNames: descriptionPathsToStatNames,
    descriptionPathToStatName: descriptionPathToStatName,
    defaultZoomInterval: defaultZoomInterval,

    copyScenario: copyScenario,
    deleteScenario: deleteScenario,
    deleteGroup: deleteGroup,
    deleteChart: deleteChart,
    doAddPresetScenario: doAddPresetScenario,
    presetVersion: PRESET_VERSION,

    getStatsDirectory: getStatsDirectory,
    get70StatUniqueName: get70StatUniqueName,
    readByPath: readByPath,
    getStatsUnits: getStatsUnits,
    getStatsTitle: getStatsTitle,
    getStatsDesc: getStatsDesc,
    buildChartConfig: buildChartConfig,
    tickMultiFormat: multiFormat,
    packStatsConfig: packStatsConfig,
    postStatsRange: postStatsRange,
    getCbasCollectionItems: getCbasCollectionItems,
    getCbasLinkSeries: getCbasLinkSeries,
    cbasChartPickers: cbasChartPickers,
    cbasChartNotApplicable: cbasChartNotApplicable,
    createStatsPoller: createStatsPoller,
    mnAdminStatsPoller: createStatsPoller(rootScope),
    getChartStep: function (zoom) {
      if (mnPoolDefault.export.compat.atLeast70) {
        return rangeZoomToStep(zoom) * 1000;
      } else {
        return zoomToStep(zoom) * 1000;
      }
    },
    getChartStart: function (zoom) {
      if (mnPoolDefault.export.compat.atLeast70) {
        return rangeZoomToSec(zoom) * 1000;
      } else {
        return zoomToMS(zoom);
      }
    }
  };

  return mnStatisticsNewService;

  function switchToFullStatInfo(config, originConfig) {
    config.step = rangeZoomToStep(originConfig.zoom);
    config.start = 0 - rangeZoomToSec(originConfig.zoom);
    if (originConfig.zoom == "minute") {
      config.timeWindow = Math.max(config.step * 2, 360);
      //in order to make sure that we recieve 12 samples UI
      //should send a bit less seconds
      //e.g. start = - N * step + 1 (- 12 * 10  + 1 = -119)
      config.start += 1;
    }
    // adjust the config for longer zoom levels
    else if (isNaN(originConfig.zoom) || originConfig.zoom >= 60000){
      fixLongChartConfig(config);
    }
  }

  function switchToSingleStat(config, originConfig) {
    let step = rangeZoomToStep(originConfig.zoom);
    config.start = -step;
    config.step = step;
    // for one-minute charts, need timeWindow at least 360
    if (originConfig.zoom == "minute") {
      config.timeWindow = Math.max(config.step * 2, 360);
    }
    // long charts need adjustment, avoid doing so if zoom < 60s
    else if (isNaN(originConfig.zoom) || originConfig.zoom >= 60000) {
      fixLongChartConfig(config);
    }
  }

  // for charts showing an hour or more, need to tweak the settings
  function fixLongChartConfig(config) {
    // for > 1-minute zoom levels, set timeWindow to step
    config.timeWindow = config.step;
    // need to adjust applyFunctions configurations. Possible applyFunctions are:
    // - []                -> ['avg_over_time']
    // - ['irate']         -> ['rate']
    // - ['irate', 'sum']  -> ['rate', 'sum']
    // - ['sum']           -> ['avg_over_time', 'sum' ]
    // - ['increase']      -> ['increase'] (no change)
    config.applyFunctions = config.applyFunctions || ['avg_over_time'];
    config.applyFunctions = config.applyFunctions.map(func => func === 'irate' ? 'rate' : func);
    if (config.applyFunctions.includes('sum') && config.applyFunctions.length == 1) {
      config.applyFunctions.unshift('avg_over_time');
    }
  }

  function createStatsPoller(scope) {
    var perChartConfig = [];
    var perChartStatsPath = [];
    var perChartScopes = [];
    var perChartOriginConfig = [];
    var currentPerChartScopes = [];
    var counter = 0;
    let heartbeat =
        new mnPoller(scope, function () {
          counter++;
          currentPerChartScopes = [...perChartScopes];
          return postStatsRange([...perChartConfig]);
        })
        .setInterval(function (resp) {
          return (resp && resp.interval) || 10000;
        })
        .subscribe(function (value) {
          if (!value.data) {
            return;
          }
          if (mnPoolDefault.export.compat.atLeast70) {
            currentPerChartScopes.forEach(scope => delete scope["mnUIStats"]);
            currentPerChartScopes.forEach(unpack70Stats(value));
          } else {
            currentPerChartScopes.forEach(function (scope, i) {
              scope["mnUIStats"] = value.data[i];
            });
          }
        })
        .onResum(function () {
          counter = 0;
          if (mnPoolDefault.export.compat.atLeast70) {
            perChartConfig.forEach(function (config, i) {
              switchToFullStatInfo(config, perChartOriginConfig[i]);
            });
          }
        });

    return {
      subscribeUIStatsPoller: subscribeUIStatsPoller,
      heartbeat: heartbeat,
      isThisInitCall: () => counter == 1
    };

    function subscribeUIStatsPoller(config, scope) {
      if (!mnPermissions.export.cluster.collection['.:.:.'].stats.read) {
        return;
      }
      let config1 = packStatsConfig(config);

      function register(config2, statPath) {
        if (mnPoolDefault.export.compat.atLeast70) {
          perChartStatsPath.push(statPath);
          delete config2.statPath;
        }

        perChartOriginConfig.push(config);
        perChartConfig.push(config2);
        perChartScopes.push(scope);

        heartbeat.throttledReload();
      }
      function omit(config2) {
        var index = perChartConfig.indexOf(config2);
        perChartConfig.splice(index, 1);
        perChartScopes.splice(perChartScopes.indexOf(scope), 1);
        perChartOriginConfig.splice(perChartScopes.indexOf(config), 1);

        if (mnPoolDefault.export.compat.atLeast70) {
          perChartStatsPath.splice(index, 1);
        }

        if (!perChartConfig.length) {
          heartbeat.stop();
        }
      }
      config1.forEach((config2) => {
        let statPath = config2.statPath;
        register(config2, statPath);
        scope.$on("$destroy", function () {
          omit(config2);
        });
      });
    }

    function unpack70Stats(resp) {
      return function (scope, i) {
        if (!resp.data[i]) {
          return;
        }
        var config = perChartConfig[i];
        if (!config) {
          return;
        }
        switchToSingleStat(config, perChartOriginConfig[i]);
        var statPath = perChartStatsPath[i];
        var data = resp.data[i].data[0];
        scope["mnUIStats"] = scope["mnUIStats"] || {
          stats: {},
          endTimestamp: resp.data[i].endTimestamp * 1000,
          startTimestamp: resp.data[i].startTimestamp * 1000
        };
        var maybeScopeHasStat = scope["mnUIStats"].stats[statPath] || {};
        if (!config.nodesAggregation) {
          scope["mnUIStats"].stats[statPath] =
            resp.data[i].data.reduce((acc, data) => {
              acc[data.metric.nodes[0]] = data;
              return acc;
            }, maybeScopeHasStat);
        } else {
          scope["mnUIStats"].stats[statPath] =
            maybeScopeHasStat;
          maybeScopeHasStat[config.nodesAggregation ? "aggregate" : data.nodes[0]] = data;
        }
      }
    }
  }

  function buildChartConfig(stats, statName, currentNode, title, unit, axis, previousData, isThisInitCall, start, step) {
    currentNode = currentNode == "all" ? "aggregate" : currentNode;
    var perNodeStats = stats.stats[statName] && stats.stats[statName][currentNode];
    var values = [];

    if (perNodeStats) {
      if (mnPoolDefault.export.compat.atLeast70) {
        if (previousData && !isThisInitCall) {
          perNodeStats.values = [perNodeStats.values.pop()];
          values = previousData.values;
        }

        perNodeStats.values.forEach(([ts, v]) => {
          values.push([ts * 1000, Number(v)]);
        });

        if (!isThisInitCall && (values.length > start/step)) {
          values = values.slice(values.length - start/step);
          previousData && (previousData.values = values);
        }
      } else {
        stats.timestamps.forEach((ts, i) => {
          var v = perNodeStats[i];
          var convertValue = v === null ? undefined : v;
          values.push([ts, convertValue]);
        });
      }
    }

    let yMin = 0;
    let yMax = 1;
    values.forEach(v => {
      yMin = yMin > v[1] ? v[1] : yMin;
      yMax = yMax < v[1] ? v[1] : yMax;
    });

    return {
      endTimestamp: stats.endTimestamp,
      startTimestamp: previousData && !isThisInitCall ? previousData.startTimestamp + step : stats.startTimestamp,
      type: 'line',
      unit: unit,
      yAxis: axis,
      yMin: yMin,
      yMax: yMax,
      key: title,
      values: values
    };
  }

  function defaultZoomInterval(zoom) {
    return mnPoolDefault.export.compat.atLeast70 ? function () {
      return rangeZoomToStep(zoom) * 1000;
    } : function (resp) {
      return resp.interval || (function () {
        switch (zoom) {
        case "minute": return 1000;
        default: return 15000;
        }
      })();
    }
  }

  // Define filter conditions
  function multiFormat(date) {
    return (timeMinute(date) < date ? formatSecond
            : timeHour(date) < date ? formatMinute
            : timeDay(date) < date ? formatHour
            : timeMonth(date) < date ? formatDayMonth
            : timeYear(date) < date ? formatDayMonth
            : formatYear)(date);
  }

  function getStatsDirectory(bucket, params) {
    //we are using this end point in new stats ui in order to tie ddocs names with ddocs stats
    //via ddocs signatures
    params = params || {
      adde: '"all"',
      adda: '"all"',
      addi: '"all"',
      addf: '"all"',
      addq: "1"
    };
    return $http({
      url: "/pools/default/buckets/" + bucket + "/statsDirectory",
      method: 'GET',
      params: params
    });
  }

  function deleteChart(chartID) {
    var group = mnStoreService.store("groups").getByIncludes(chartID, "charts");
    group.charts.splice(group.charts.indexOf(chartID), 1);
    mnStoreService.store("charts").delete(chartID);
  }

  function deleteGroup(groupID) {
    var scenario = mnStoreService.store("scenarios").getByIncludes(groupID, "groups");
    scenario.groups.splice(scenario.groups.indexOf(groupID), 1);
    var group = mnStoreService.store("groups").get(groupID);
    group.charts.forEach(function (chartID) {
      mnStoreService.store("charts").delete(chartID);
    });
    mnStoreService.store("groups").delete(groupID);
  }

  function deleteScenario(scenarioID) {
    var scenario = mnStoreService.store("scenarios").get(scenarioID);
    mnStoreService.store("scenarios").deleteItem(scenario);
    scenario.groups.forEach(function (groupID) {
      var group = mnStoreService.store("groups").get(groupID);
      mnStoreService.store("groups").deleteItem(group);
      group.charts.forEach(function (chartID) {
        mnStoreService.store("charts").delete(chartID);
      });
    });
  }

  function copyScenario(scenario, copyFrom) {
    scenario = mnStoreService.store("scenarios").add(scenario);
    scenario.groups = (copyFrom.groups || []).map(function (groupID) {
      var groupToCopy = mnStoreService.store("groups").get(groupID);
      var copiedGroup = mnStoreService.store("groups").add(groupToCopy);
      copiedGroup.preset = false;
      copiedGroup.charts = (copiedGroup.charts || []).map(function (chartID) {
        var chartToCopy = mnStoreService.store("charts").get(chartID);
        var copiedChart = mnStoreService.store("charts").add(chartToCopy);
        copiedChart.preset = false;
        return copiedChart.id;
      });
      return copiedGroup.id;
    });
  }

  function getStatsTitle(stats) {
    return Object.keys(stats).map(function (descPath) {
      var desc = mnStatisticsNewService.readByPath(descPath);
      return desc ? desc.title : descPath.split(".").pop();
    }).join(", ");
  }

  function getStatsDesc(stats) {
    return Object.keys(stats).map(function (descPath) {
      var desc = mnStatisticsNewService.readByPath(descPath);
      if (desc) {
        return "<b>" + desc.title + "</b><p>" + desc.desc + "</p>";
      } else {
        return "<b>" + descPath.split(".").pop() + "</b>" +
          "<p>There is no such stat name anymore. Edit the chart in order to remove it.</p>";
      }
    }).join("");
  }

  function getStatsUnits(stats) {
    var units = {};
    Object.keys(stats).forEach(function (descPath) {
      if (!stats[descPath]) {
        return;
      }
      var desc = mnStatisticsNewService.readByPath(descPath);
      if (desc) {
        units[desc.unit] = true;
      }
    });
    return units;
  }

  function readByPath(descPath) {
    var paths = descPath.split('.');
    var statsDesc = mnStatisticsDescriptionService.getStats();
    var i;

    for (i = 0; i < paths.length; ++i) {
      if (statsDesc[paths[i]] == undefined) {
        return undefined;
      } else {
        statsDesc = statsDesc[paths[i]];
      }
    }
    return statsDesc;
  }

  function isPerBucketStat(path) {
    return path.split(".")[0].includes("-");
  }

  function postStatsRange(perChartConfig) {
    return $http({
      url: '/pools/default/stats/range/',
      method: 'POST',
      mnHttp: {
        group: "global",
        isNotForm: true
      },
      data: perChartConfig
    });
  }

  //Options for the Analytics collection picker: the collections that have
  //reported per-collection metrics over the dashboard's zoom (at least the
  //last 15 minutes), ingested, copied into or listed for, plus how many the
  //limit leaves out.
  function getCbasCollectionItems(zoom) {
    return postStatsRange([{
      metric: [{label: "name", operator: "=~",
                value: "cbas_ingestion_collection_records_total|cbas_collection_copy_documents_total|" +
                       "cbas_collection_copy_bytes_total|cbas_collection_external_files_listed_total"}],
      nodesAggregation: "none",
      start: Math.min(-900, 0 - rangeZoomToSec(zoom)),
      step: Math.max(60, rangeZoomToStep(zoom))
    }, {
      metric: [{label: "name", value: "cbas_ingestion_collection_metrics_collections"},
               {label: "state", value: "excluded"}],
      applyFunctions: ["sum"],
      nodesAggregation: "sum",
      start: -60,
      step: 10
    }]).then(resp => resp.data);
  }

  //Series for the Analytics Link and Bucket pickers: every link the catalog
  //holds, and every link, with its buckets, that some per-link series saw
  //over the dashboard's zoom. Info names each link and its type, whether used
  //or not; connected covers DCP links, consumer lag streaming ones, incoming
  //records any link that has taken data in, and the COPY and list series the
  //links of external stores. The last keep a dropped link in the list while
  //its data is still on the charts. mnStatisticsDescription.cbasLinkItems
  //makes the options.
  function getCbasLinkSeries(zoom) {
    return postStatsRange([{
      metric: [{label: "name", operator: "=~",
                value: "cbas_link_info|cbas_link_connected|cbas_stream_consumer_lag_records|" +
                       "cbas_incoming_records_total|cbas_link_copy_statements_total|" +
                       "cbas_link_external_list_requests_total"}],
      nodesAggregation: "none",
      start: Math.min(-900, 0 - rangeZoomToSec(zoom)),
      step: Math.max(60, rangeZoomToStep(zoom))
    }]).then(resp => resp.data);
  }

  //Which of the page's Analytics pickers narrow a chart: link (and bucket)
  //when one of its stats is labelled by link, collection when one is a
  //per-collection @items stat.
  function cbasChartPickers(chart) {
    let rv = {link: false, collection: false};
    getStatsProp((chart && chart.stats) || {}).forEach(statPath => {
      if (statPath.indexOf("@cbas-.@items.") === 0) {
        rv.collection = true;
      }
      let desc = readByPath(statPath);
      let name = desc && desc.metric && desc.metric.name;
      if (name && mnStatisticsDescription.cbasLinkLabelled[name] !== undefined) {
        rv.link = true;
      }
    });
    return rv;
  }

  //Whether a chart can have nothing to show for a link of the given type:
  //every one of its stats is labelled by link and none applies to the type.
  //A chart with a stat the link does not narrow always has something.
  function cbasChartNotApplicable(chart, type) {
    let names = getStatsProp((chart && chart.stats) || {}).map(statPath => {
      let desc = readByPath(statPath);
      return desc && desc.metric && desc.metric.name;
    });
    return !!type && names.length > 0 && names.every(name =>
      name && mnStatisticsDescription.cbasLinkLabelled[name] !== undefined &&
        !mnStatisticsDescription.cbasLinkTypeApplies(name, type));
  }

  function getServiceNameFromDescriptionPath(descPath) {
    var splitted = descPath.split(".");
    return splitted[0].substring(1, splitted[0].length-1);
  }

  function descriptionPathToStatName(descPath, items) {
    if (mnPoolDefault.export.compat.atLeast70) {
      return descPath;
    } else {
      let splitted = descPath.split(".");
      let service = getServiceNameFromDescriptionPath(descPath);
      let maybeItem = descPath.includes("@items") && ((items || {})[service])
      return (maybeItem || "") + splitted[splitted.length - 1];
    }
  }

  function getStatsProp(stats) {
    return Array.isArray(stats) ? stats : Object.keys(stats);
  }

  function descriptionPathsToStatNames(stats, items) {
    return getStatsProp(stats).map(function (descPath) {
      return descriptionPathToStatName(descPath, items);
    });
  }


  function zoomToMS(zoom) {
    switch (zoom) {
    case "minute": return 60000;
    case "hour": return 3600000;
    case "day": return 86400000;
    case "week": return 604800000;
    case "month": return 2628000000;
    default: return zoom ? zoom : 60000;
    }
  }

  function zoomToStep(zoom) {
    if (Number.isFinite(zoom)) {
      return zoom;
    }
    return zoomToMS(zoom) / 60000;
  }

  function rangeZoomToSec(zoom) {
    switch(zoom){
    case "minute": return zoomToMS(zoom) / 1000 * 2;
    default: return zoomToMS(zoom) / 1000;
    }
  }

  function rangeZoomToStep(zoom) {
    switch (zoom) {
    case "minute": return 10;
    case "hour":
    case "day":
    case "week":
    case "month": return zoomToMS(zoom) / 1000 / 100; //100 - how many steps we have
    default: return zoom ? (zoom / 1000) : 10;
    }
  }

  function get70StatUniqueName(cfg) {
    return cfg.metric.name + (cfg.applyFunctions ? ("_" + cfg.applyFunctions.join("")) : "");
  }

  function packStatsConfig(config, doNotAssignStatPath) {
    let cfg = {};

    if (config.node !== "all") {
      cfg.nodes = [config.node];
    }

    if (mnPoolDefault.export.compat.atLeast70) {
      let rv = [];

      switchToFullStatInfo(cfg, config);

      getStatsProp(config.stats).forEach(statPath => {
        let statDesc = readByPath(statPath);
        if (!statDesc) {
          return;
        }
        let cfg1 = Object.assign(doNotAssignStatPath ? {} : {statPath: statPath}, cfg);
        let service = getServiceNameFromDescriptionPath(statPath);
        cfg1.metric = Object.assign({}, statDesc.metric);
        if (isPerBucketStat(statPath)) {
          if (statDesc.bucket === null || config.bucket === '') {
            delete cfg1.metric.bucket;
          } else {
            cfg1.metric[statDesc.bucketLabel || "bucket"] = config.bucket;
          }
        }
        if (config.scope) {
          cfg1.metric.scope = config.scope;
        }
        if (config.scope_id) {
          cfg1.metric.scope_id = config.scope_id;
        }
        if (config.collection) {
          cfg1.metric.collection = config.collection;
        }
        if (config.collection_id) {
          cfg1.metric.collection_id = config.collection_id;
        }
        //the page's Link and Bucket pickers narrow the stats labelled by link
        Object.assign(cfg1.metric, mnStatisticsDescription.cbasLinkFilterLabels(
          cfg1.metric.name, (config.items || {}).cbasLink, (config.items || {}).cbasBucket));
        if (config.node == "all" && !config.specificStat) {
          cfg1.nodesAggregation = statDesc.nodesAggregation;
        }
        if (statDesc.applyFunctions || config.applyFunctions) {
          cfg1.applyFunctions = statDesc.applyFunctions || config.applyFunctions;
        }
        if (statPath.includes("@items")) {
          cfg1.metric[service] = config.items[service];
        }
        let httpParamsModifier = mnStatisticsDescription.maybeGetLabelsModifier(service);
        if (httpParamsModifier) {
          cfg1 = httpParamsModifier(cfg1);
        }
        cfg1.metric = Object.keys(cfg1.metric).map(labelName => {
          let rv = {};
          let labelValue = cfg1.metric[labelName];
          if (labelValue) {
            rv.label = labelName;
            rv.value = labelValue;
          }
          let operator = mnStatisticsDescription.maybeGetLabelOperator(statPath+"."+labelName);
          if (operator) {
            rv.operator = operator;
          }
          return rv;
        });
        if (config.alignTimestamps) {
          cfg1.alignTimestamps = true;
        }
        if (config.zoom !== "minute" && (isNaN(config.zoom) || config.zoom >= 60000)) {
          fixLongChartConfig(cfg1);
        }
        rv.push(cfg1);
      });
      return rv;
    } else {
      cfg.step = config.step || zoomToStep(config.zoom);
      cfg.startTS = 0 - zoomToMS(config.zoom);
      cfg.stats = descriptionPathsToStatNames(config.stats, config.items);
      cfg.bucket = config.bucket;
      if (config.node == "all" && !config.specificStat) {
        cfg.aggregate = true;
      }
      return [cfg];
    }
  }

  function prepareNodesList(params) {
    return mnServersService.getNodes().then(function (nodes) {
      var rv = {};
      rv.nodesNames = _(nodes.active).filter(function (node) {
        return !(node.clusterMembership === 'inactiveFailed') && !(node.status === 'unhealthy');
      }).map("hostname").value();

      rv.nodesNames.unshift("All Server Nodes (" + rv.nodesNames.length + ")");
      rv.nodesNames.selected = params.statsHostname === "all" ? rv.nodesNames[0] : params.statsHostname;

      return rv;
    });
  }

  function doAddPresetScenario() {
    presetScenario().forEach(function (scenario) {
      scenario.preset = true;
      scenario.groups = scenario.groups.map(function (group) {
        group.preset = true;
        group.charts = group.charts.map(function (chart) {
          chart.preset = true;
          chart = mnStoreService.store("charts").add(chart);
          return chart.id;
        });
        group = mnStoreService.store("groups").add(group);
        return group.id;
      });
      mnStoreService.store("scenarios").add(scenario);
    });
  }

  //Two dashboards, as the server's Cluster Overview and All Services are:
  //Overview, the default, says whether anything is wrong and where; Service
  //Details has a section for each area of the service, each complete, so
  //Overview's charts of an area are in its section too. The cluster state
  //and the machines' resources are Overview's alone.
  function presetScenario() {
    return [{
      name: "Overview",
      uiid: "mn-cluster-overview",
      desc: "Whether the service is healthy, across the cluster and on each node.",
      groups: overviewGroups()
    }, {
      name: "Service Details",
      uiid: "mn-service-details",
      desc: "The service's charts by area, to look into what Overview shows.",
      groups: cbasPresetGroups()
    }];
  }

  function overviewGroups() {
    return [
      cbasGroup("Cluster Overview", [
        ["@cbas.cbas_cluster_state_active"],
        ["@cbas.cbas_cluster_state_transitions_total"],
        ["@cbas.cbas_requests_total"],
        ["@cbas.cbas_request_duration_p50", "@cbas.cbas_request_duration_p95"],
        ["@cbas.cbas_requests_failed_total",
         "@cbas.cbas_requests_rejected_total",
         "@cbas.cbas_requests_cancelled_total"],
        ["@cbas.cbas_queued_jobs", "@cbas.cbas_running_jobs"],
        ["@cbas.cbas_active_links"],
        ["@cbas-.cbas_incoming_records_total"],
        ["@cbas-.cbas_failed_to_parse_records_total"],
        ["@cbas.cbas_link_dcp_freshness_lag_seconds"],
        ["@cbas.cbas_disk_used_bytes"],
        ["@cbas.cbas_cloud_cache_used_bytes", "@cbas.cbas_cloud_cache_capacity_bytes"]
      ].map(totalChart), {uiid: "mn-cluster-overview-group"}),
      cbasGroup("Node Overview", [
        ["@system.sys_cpu_utilization_rate"],
        ["@system.sys_mem_actual_free"],
        ["@system.sys_swap_used"],
        ["@cbas.cbas_heap_memory_used_bytes"],
        ["@cbas.cbas_system_load_average"],
        ["@cbas.cbas_disk_used_bytes"],
        ["@cbas.cbas_pending_merge_ops"]
      ].map(cbasChart), {uiid: "mn-node-overview-group"})
    ];
  }

  //One line for the whole cluster, whatever the number of stats: each is
  //aggregated across the nodes as its description says.
  function totalChart(stats) {
    return Object.assign(cbasChart(stats), {specificStat: false});
  }

  //A chart of one stat shows a line per node; a chart of several shows each
  //stat across the cluster, aggregated as its description says.
  function cbasChart(stats) {
    return {
      stats: stats.reduce((acc, stat) => {
        acc[stat] = true;
        return acc;
      }, {}),
      size: "small",
      specificStat: stats.length == 1
    };
  }

  function cbasGroup(name, charts, extra) {
    return Object.assign({
      name: name,
      enterprise: true,
      charts: charts.map(chart => Array.isArray(chart) ? cbasChart(chart) : chart)
    }, extra);
  }

  //Service Details, by area; the chart builder offers the other Analytics
  //stats in mn_statistics_description.js
  function cbasPresetGroups() {
    return [
      cbasGroup("Requests", [
        totalChart(["@cbas.cbas_requests_total"]),
        ["@cbas.cbas_pending_requests"],
        ["@cbas.cbas_request_duration_p50", "@cbas.cbas_request_duration_p95"],
        ["@cbas.cbas_request_queue_wait_p95"],
        ["@cbas.cbas_requests_failed_total",
         "@cbas.cbas_requests_rejected_total",
         "@cbas.cbas_requests_cancelled_total"],
        ["@cbas.cbas_client_requests_java",
         "@cbas.cbas_client_requests_dotnet",
         "@cbas.cbas_client_requests_cxx_core",
         "@cbas.cbas_client_requests_go",
         "@cbas.cbas_client_requests_python",
         "@cbas.cbas_client_requests_none",
         "@cbas.cbas_client_requests_other"],
        //what column storage saved the queries: nodes skipped by a filter,
        //and pages a projection did not need
        ["@cbas.cbas_column_mega_leaf_nodes_read",
         "@cbas.cbas_column_mega_leaf_nodes_skipped_min_max",
         "@cbas.cbas_column_mega_leaf_nodes_skipped_value_filter"],
        ["@cbas.cbas_column_pages_read", "@cbas.cbas_column_pages_skipped"],
        //what the queries returned to their clients
        ["@cbas.cbas_result_rows_total"],
        ["@cbas.cbas_result_bytes_total"],
        //every node takes HTTP, so these are per node
        ["@cbas.cbas_http_requests_total"],
        ["@cbas.cbas_queued_http_requests_size"],
        ["@cbas.cbas_http_requests_failed_total"]
      ], {uiid: "mn-service-details-group"}),
      cbasGroup("Jobs and Memory", [
        totalChart(["@cbas.cbas_queued_jobs", "@cbas.cbas_running_jobs"]),
        ["@cbas.cbas_job_memory_reserved_bytes", "@cbas.cbas_job_memory_budget_bytes"],
        ["@cbas.cbas_job_cores_reserved", "@cbas.cbas_job_cores_budget"],
        ["@cbas.cbas_job_admission_wait_p95"],
        ["@cbas.cbas_spill_used_bytes"],
        //operators whose input did not fit in their memory
        ["@cbas.cbas_spill_write_bytes_total", "@cbas.cbas_spill_read_bytes_total"],
        ["@cbas.cbas_spill_files_created_total"],
        //each node's, then the sums over the nodes
        ["@cbas.cbas_heap_memory_used_bytes"],
        ["@cbas.cbas_heap_memory_used_bytes", "@cbas.cbas_heap_memory_max_bytes"],
        ["@cbas.cbas_heap_memory_committed_bytes"],
        ["@cbas.cbas_direct_memory_used_bytes"],
        ["@cbas.cbas_gc_time_seconds_total"],
        ["@cbas.cbas_thread_count"],
        ["@system.sysproc_mem_resident_java_cbas"]
      ]),
      //the page's Link picker narrows those of these charts labelled by link
      cbasGroup("Ingestion", [
        totalChart(["@cbas-.cbas_incoming_records_total"]),
        totalChart(["@cbas-.cbas_failed_to_parse_records_total"]),
        totalChart(["@cbas.cbas_active_links"]),
        ["@cbas.cbas_link_state_running", "@cbas.cbas_link_state_temporarily_failed"],
        totalChart(["@cbas.cbas_link_dcp_freshness_lag_seconds"]),
        ["@cbas.cbas_link_dcp_freshness_collections_behind"],
        ["@cbas.cbas_dcp_seqno_lag"],
        ["@cbas.cbas_stream_consumer_lag_records"],
        ["@cbas.cbas_stream_dead_letter_records_total"],
        ["@cbas.cbas_ingestion_blocked_seconds_total"],
        ["@cbas.cbas_ingestion_reconnects_total"],
        ["@cbas.cbas_ingestion_memory_component_discards_total"],
        //the /api/v1/status/ingestion endpoint the workbench polls
        ["@cbas.cbas_ingestion_status_requests_total"],
        ["@cbas.cbas_ingestion_status_request_p95"],
        ["@cbas.cbas_ingestion_status_response_bytes_p95"]
      ]),
      //COPY statements and the listings of external stores. The page's Link
      //picker narrows all but the COPY time, which has no link label
      cbasGroup("External Data", [
        ["@cbas.cbas_link_copy_from_succeeded",
         "@cbas.cbas_link_copy_to_succeeded",
         "@cbas.cbas_link_copy_failed"],
        ["@cbas.cbas_link_copy_documents_from", "@cbas.cbas_link_copy_documents_to"],
        ["@cbas.cbas_link_copy_bytes_from", "@cbas.cbas_link_copy_bytes_to"],
        ["@cbas.cbas_copy_duration_p50", "@cbas.cbas_copy_duration_p95"],
        ["@cbas.cbas_link_external_files_listed_total",
         "@cbas.cbas_link_external_files_filtered_total"],
        ["@cbas.cbas_link_external_list_requests_total"]
      ]),
      //@items stats, which the page's Collection picker narrows; "All
      //collections" is its default
      cbasGroup("Collections", [
        ["@cbas-.@items.cbas_ingestion_collection_records_total"],
        ["@cbas-.@items.cbas_dcp_freshness_lag_seconds"],
        ["@cbas-.@items.cbas_collection_dcp_seqno_lag"],
        //progress is the ratio; the two lines meet when it is caught up
        ["@cbas-.@items.cbas_ingestion_collection_items_ingested",
         "@cbas-.@items.cbas_ingestion_collection_items_to_ingest"],
        ["@cbas-.@items.cbas_collection_column_object_collapses_total"],
        ["@cbas-.@items.cbas_collection_column_columns"],
        ["@cbas-.@items.cbas_collection_column_schema_bytes"],
        ["@cbas-.@items.cbas_collection_column_promotion_capped_total"],
        ["@cbas-.@items.cbas_collection_copy_documents_total"],
        ["@cbas-.@items.cbas_collection_copy_bytes_total"],
        ["@cbas-.@items.cbas_collection_external_files_listed_total",
         "@cbas-.@items.cbas_collection_external_files_filtered_total"]
      ].map(totalChart)),
      cbasGroup("Storage", [
        //the cluster's, then each node's
        totalChart(["@cbas.cbas_disk_used_bytes"]),
        ["@cbas.cbas_disk_used_bytes"],
        //only where the OS reports per-process I/O, as Linux does
        ["@cbas.cbas_io_reads_total"],
        ["@cbas.cbas_io_writes_total"],
        ["@cbas.cbas_pending_merge_ops"],
        ["@cbas.cbas_pending_flush_ops"],
        //a cluster-wide sum and a per-partition maximum: on one axis the sum
        //would flatten the maximum, which is the one with a limit to watch
        ["@cbas.cbas_lsm_disk_components"],
        ["@cbas.cbas_lsm_disk_components_max"],
        ["@cbas.cbas_lsm_merge_backlog_components"],
        ["@cbas.cbas_flush_p95", "@cbas.cbas_merge_p95"],
        //their ratio is the write amplification of merging
        ["@cbas.cbas_flushed_bytes_total", "@cbas.cbas_merged_bytes_total"],
        ["@cbas.cbas_failed_flush_ops_total", "@cbas.cbas_failed_merge_ops_total"],
        //schemas whose field names behave like keys: what collapsed, and
        //what came back out as columns
        ["@cbas.cbas_column_collapses_rate",
         "@cbas.cbas_column_collapses_wide_window",
         "@cbas.cbas_column_collapses_sparsity",
         "@cbas.cbas_column_collapses_growing_children"],
        ["@cbas.cbas_column_keys_promoted_total",
         "@cbas.cbas_column_promotion_stopped_total",
         "@cbas.cbas_column_promotion_capped_total"],
        ["@cbas.cbas_column_columns_max"],
        ["@cbas.cbas_column_schema_max_bytes"],
        ["@cbas.cbas_column_transform_seconds_total"],
        ["@cbas.cbas_column_transform_rows_total"]
      ]),
      cbasGroup("Blob Storage", [
        ["@cbas.cbas_cloud_cache_used_bytes", "@cbas.cbas_cloud_cache_capacity_bytes"],
        ["@cbas.cbas_remote_storage_request_p50", "@cbas.cbas_remote_storage_request_p95"],
        ["@cbas.cbas_remote_storage_request_errors_total"],
        ["@cbas.cbas_remote_storage_read_requests_throttled_total",
         "@cbas.cbas_remote_storage_write_requests_throttled_total"],
        ["@cbas.cbas_cloud_access_refresh_p95"],
        ["@cbas.cbas_cloud_access_writes_refused_total"]
      ]),
      //each node's traffic: between the Analytics nodes, and leaving the
      //cluster, then each by channel over both directions; and what a node
      //exchanges with its own process, which is not between nodes, as a self
      //line beside each direction
      cbasGroup("Network", [
        ["@cbas.cbas_network_internode_sent", "@cbas.cbas_network_self_sent"],
        ["@cbas.cbas_network_internode_received", "@cbas.cbas_network_self_received"],
        ["@cbas.cbas_network_external_sent"],
        ["@cbas.cbas_network_external_received"],
        ["@cbas.cbas_network_data",
         "@cbas.cbas_network_result",
         "@cbas.cbas_network_messaging",
         "@cbas.cbas_network_ipc"],
        ["@cbas.cbas_network_remote_storage",
         "@cbas.cbas_network_external_storage",
         "@cbas.cbas_network_dcp",
         "@cbas.cbas_network_kafka"]
      ]),
      //USING AI runs on the cluster controller; functions on every node
      cbasGroup("USING AI and Functions", [
        totalChart(["@cbas.cbas_using_ai_requests_total"]),
        totalChart(["@cbas.cbas_using_ai_calls_in_flight",
                    "@cbas.cbas_using_ai_calls_max",
                    "@cbas.cbas_using_ai_calls_waiting"]),
        totalChart(["@cbas.cbas_using_ai_calls_refused_total"]),
        ["@cbas.cbas_using_ai_call_p95"],
        totalChart(["@cbas.cbas_using_ai_tokens_prompt",
                    "@cbas.cbas_using_ai_tokens_completion"]),
        ["@cbas.cbas_http_function_calls_total"],
        ["@cbas.cbas_http_function_calls_failed_total",
         "@cbas.cbas_http_function_retries_total",
         "@cbas.cbas_http_function_rate_limited_total"],
        ["@cbas.cbas_http_function_call_p95"]
      ]),
      //what the catalog holds, from the cluster controller, and options
      //changed or waiting on a restart
      cbasGroup("Catalog and Configuration", [
        totalChart(["@cbas.cbas_links"]),
        totalChart(["@cbas.cbas_collections"]),
        totalChart(["@cbas.cbas_indexes", "@cbas.cbas_views", "@cbas.cbas_udf_libraries"]),
        ["@cbas.cbas_config_restart_pending"],
        ["@cbas.cbas_config_changes_total",
         "@cbas.cbas_config_live_apply_failures_total"],
        totalChart(["@cbas.cbas_rbac_user_grants_removed_total"])
      ])
    ];
  }
}
