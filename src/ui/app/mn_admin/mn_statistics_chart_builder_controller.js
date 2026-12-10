/*
Copyright 2020-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

import _ from "lodash"
import mnStatisticsDescription from "./mn_statistics_description.js";

export {mnFormatStatsSections, mnStatisticsNewChartBuilderController}

function mnFormatStatsSections() {
  return function (section) {
    if (section.includes("@")) {
      section = section.substr(1);
    }

    if (section.includes("-")) {
      section = section.substr(0, section.length-1);
    }

    switch (section) {
    case "items": return "Item";
    case "system": return "System";
    case "xdcr": return "XDCR";
    default: return section;
    }
  };
}

mnStatisticsNewChartBuilderController.$inject = ["$rootScope", "mnStatisticsNewService", "chart", "group", "scenario", "$uibModalInstance", "mnStatisticsDescriptionService", "$state", "mnFormatStatsSectionsFilter", "mnFormatServicesFilter", "mnStoreService", "mnUserRolesService"];
function mnStatisticsNewChartBuilderController($rootScope, mnStatisticsNewService, chart, group, scenario, $uibModalInstance, mnStatisticsDescriptionService, $state, mnFormatStatsSectionsFilter, mnFormatServicesFilter, mnStoreService, mnUserRolesService) {
  var vm = this;
  vm.isEditing = !!chart;
  vm.create = create;

  vm.units = {};
  vm.breadcrumbs = {};
  vm.showInPopup = false;
  //the services this product runs; the description module still carries
  //the others, from the server UI it was forked from
  vm.tabs = ["@system", "@cbas"];

  vm.statIsNotSupported = [];
  vm.onStatChecked = onStatChecked;
  vm.onSpecificChecked = onSpecificChecked;
  vm.maybeDisableField = maybeDisableField;
  vm.filterStats = filterStats;
  vm.selectTab = selectTab;
  vm.statsDesc = mnStatisticsDescriptionService.getStats();
  vm.getSelectedStats = getSelectedStats;
  vm.getSelectedStatsLength = getSelectedStatsLength;
  vm.filterGroupName = filterGroupName;
  vm.isOffered = isOffered;
  vm.tabLabel = tabLabel;

  var selectedByNodeStats = {};
  var selectedStats = {};

  activate();

  //the whole console is the product, so the service's own tab is not named
  //after it
  function tabLabel(name) {
    return name === "@cbas" ? "Service" :
      mnFormatServicesFilter(mnFormatStatsSectionsFilter(name));
  }

  //a retired stat is offered only to the chart that already has it, so that
  //it can be unchecked
  function isOffered(descPath) {
    return !mnStatisticsDescription.isRetiredStat(descPath) ||
      !!vm.newChart.stats[descPath];
  }

  function selectTab(name) {
    vm.tab = name;
  }

  function getSelectedStatsLength() {
    return Object.keys(getSelectedStats()).length;
  }

  function getSelectedStats() {
    return Object
      .keys(vm.newChart.stats)
      .reduce(function (acc, key) {
        if (vm.newChart.stats[key]) {
          acc[key] = vm.newChart.stats[key];
        }
        return acc;
      }, {});
  }

  function reActivateStats() {
    vm.units = {};
    vm.breadcrumbs = {};
    vm.disableStats = false;

    Object.keys(getSelectedStats()).forEach(onStatChecked);
  }

  function filterStats(section) {
    return !section.includes("-");
  }

  function maybeDisableField(descPath) {
    var stat = mnStatisticsNewService.readByPath(descPath);
    return ((vm.newChart.specificStat == "false") &&
            vm.disableStats && !vm.units[stat.unit]) ||
      (vm.newChart.specificStat == "true" &&
       vm.disableStats &&
       !vm.newChart.stats[descPath]);
  }

  function onSpecificChecked() {
    if (vm.newChart.specificStat == "true") {
      selectedStats = vm.newChart.stats;
      vm.newChart.stats = selectedByNodeStats;
    } else {
      selectedByNodeStats = vm.newChart.stats;
      vm.newChart.stats = selectedStats;
    }

    reActivateStats();
  }

  function onStatChecked(descPath) {
    var desc = mnStatisticsNewService.readByPath(descPath);
    var breadcrumb = descPath.split(".");
    if (!desc) {
      vm.newChart.stats[descPath] = false;
      vm.statIsNotSupported.push(breadcrumb.pop());
      return;
    }
    var value = vm.newChart.stats[descPath];

    if (vm.units[desc.unit] === undefined) {
      vm.units[desc.unit] = 0;
    }

    if (value) {
      vm.units[desc.unit] += 1;
      vm.breadcrumbs[breadcrumb
                     .map(mnFormatStatsSectionsFilter)
                     .map(mnFormatServicesFilter)
                     .join(" > ")] = true;
    } else {
      vm.units[desc.unit] -= 1;
      delete vm.breadcrumbs[breadcrumb
                            .map(mnFormatStatsSectionsFilter)
                            .map(mnFormatServicesFilter)
                            .join(" > ")];
    }

    var selectedUnitsCount =
        Object.keys(vm.units).reduce(function (acc, key) {
          if (vm.units[key] > 0) {
            acc += 1
          }
          return acc;
        }, 0);

    if (vm.newChart.specificStat !== "false") {
      vm.disableStats = selectedUnitsCount >= 1;
    } else {
      vm.disableStats = selectedUnitsCount >= 2;
    }
  }

  function activate() {
    if (vm.isEditing) {
      vm.newChart = _.cloneDeep(chart);
      vm.newChart.specificStat = vm.newChart.specificStat.toString();
      vm.selectedGroup = group.id;
      vm.groups = scenario.groups.map(function (id) {
        return mnStoreService.store("groups").get(id);
      });
      vm.groupIds = vm.groups.map(group => group.id);
      Object.keys(vm.newChart.stats).forEach(onStatChecked);
    } else {
      vm.newChart = {
        stats: {},
        size: "small",
        specificStat: "true"
      };
    }

    vm.bucket = $state.params.scenarioBucket;

    if (vm.isEditing) {
      vm.tab = Object.keys(chart.stats).map(function (stat) {
        var tab = stat.split(".")[0];
        if (tab.includes("-")) {
          tab = tab.substr(0, tab.length-1);
        }
        return tab;
      }).sort(function(a, b) {
        return vm.tabs.indexOf(a) - vm.tabs.indexOf(b);
      })[0];
    }
    if (!vm.tabs.includes(vm.tab)) {
      vm.tab = vm.tabs[0];
    }
  }

  function create() {
    var chart = {
      size: vm.newChart.size,
      specificStat: vm.newChart.specificStat === "true",
      id: vm.newChart.id,
      stats: getSelectedStats()
    };
    var toGroup = mnStoreService.store("groups").get(vm.selectedGroup || group.id);
    var fromGroup;
    if (vm.isEditing) {
      if (group.id !== vm.selectedGroup) {
        fromGroup = mnStoreService.store("groups").get(group.id);
        fromGroup.charts.splice(fromGroup.charts.indexOf(chart.id), 1);
        toGroup.charts.push(chart.id);
      }
      mnStoreService.store("charts").put(chart);
    } else {
      toGroup.charts.push(mnStoreService.store("charts").add(chart).id);
    }
    mnUserRolesService.saveDashboard().then(() => {
      $rootScope.$broadcast("scenariosChanged");
      $uibModalInstance.close();
    });
  }

  function filterGroupName(groupId) {
    return (vm.groups.find((group) => groupId === group.id)).name;
  }

}
