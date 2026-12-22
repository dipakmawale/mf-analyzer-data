



var loopInterval;


 
// if ($(window).width() > 991 && $(".niftyInfoCont").length) {
    // $(".niftyInfoCont").mCustomScrollbar({ scrollbarPosition: "outside" });
// }

// if ($(window).width() > 991 && $(".NiftyInfoCont").length) {
  // $(".NiftyInfoCont").mCustomScrollbar();
// }
// if ($(window).width() > 991 && $(".NiftyInfoCont1").length) {
    // $(".NiftyInfoCont1").mCustomScrollbar({ scrollbarPosition: "inside" });
// }

function headerNav() {
    var scrollTrigger = 0; // px
    var header_height = $("header").innerHeight();
    $("body").css("padding-top", header_height);
    var backToTop = function () {
        var scrollTop = $(window).scrollTop();
        if (scrollTop > scrollTrigger) {
            $("header").addClass("stickyBar");
        } else {
            // $('body').css('padding-top', 0);
            $("header").removeClass("stickyBar");
        }
    };
    backToTop();
    $(window).on("scroll", function () {
        backToTop();
    });
    window.prettyPrint && prettyPrint();
    $(document).on("click", ".yamm .dropdown-menu", function (e) {
        e.stopPropagation();
    });
    //    // Use mouseenter/mouseleave instead of hover for better control
    //    $('.nav-pills > li > a').on('mouseenter', function () {
    //        const $this = $(this);
    //        const targetTab = $this.attr('aria-controls');

    //        // Remove existing classes from all
    //        $('.tab-v3 .tab-pane').removeClass('active show in');
    //        $('.nav-pills > li').removeClass('active');

    //        // Add active to current
    //        $this.parent().addClass('active');
    //        $('#' + targetTab).addClass('active show in');
    //    });

    //    $('.nav-pills > li').on('mouseleave', function () {
    //        const $defaultLi = $('.defaultli');
    //        const $defaultPane = $('.defaultcont');

    //        // Reset to default
    //        $('.nav-pills > li').removeClass('active');
    //        $('.tab-v3 .tab-pane').removeClass('active show in');

    //        $defaultLi.addClass('active');
    //        $defaultPane.addClass('active show in');
    //    });

    //    // Dropdown hover handling
    //    if ($('.no-touch').length) {
    //        $(".dropdown").hover(
    //            function () {
    //                $('.tab-v3 .tab-pane').removeClass('active show in');
    //                $(this).addClass('open');
    //                $('.defaultcont').addClass('active show in');
    //            },
    //            function () {
    //                $(this).removeClass('open');
    //            }
    //        );
    //    }

    //    // Reset on yamm-fw hover out
    //    $(".yamm-fw").hover(
    //        function () {
    //            // Hover In: Already handled
    //        },
    //        function () {
    //            // Hover Out: Reset to default
    //            $(".nav-pills > li").removeClass("active");
    //            $(".defaultli").addClass("active");
    //            $("header .tab-content > .tab-pane").removeClass("active show in");
    //            $(".defaultcont").addClass("active show in");
    //        }
    //    );
    //}
};
function setupTabHover() {
    let isInTab = false;
    let isInPane = false;
    let resetTimer;

    $(".nav-pills > li > a").on("mouseenter", function () {
        const $this = $(this);
        const targetId = $this.attr("aria-controls")?.trim(); // Trim whitespace!

        if (!targetId) return;

        console.log("Hovered tab:", targetId);

        // Clear all active
        $(".nav-pills > li").removeClass("active");
        $(".tab-v3 .tab-pane").removeClass("active show in");

        // Set new active
        $this.parent().addClass("active");
        $("#" + targetId).addClass("active show in");

        console.log("Activated pane:", $("#" + targetId));
    });

    $(".nav-pills > li").on("mouseenter", function () {
        isInTab = true;
        clearTimeout(resetTimer);
    }).on("mouseleave", function () {
        isInTab = false;
        checkMouseExit();
    });

    $(".tab-v3 .tab-pane").on("mouseenter", function () {
        isInPane = true;
        clearTimeout(resetTimer);
    }).on("mouseleave", function () {
        isInPane = false;
        checkMouseExit();
    });

    function checkMouseExit() {
        resetTimer = setTimeout(function () {
            if (!isInTab && !isInPane) {
               

                $(".nav-pills > li").removeClass("active");
                $(".tab-v3 .tab-pane").removeClass("active show in");

                //$(".defaultli").addClass("active");
                //$(".defaultcont").addClass("active show in");

               
            }
        }, 150);
    }
}

$(document).ready(function () {
    const $dropdown = $(".dropdown.yamm-fw");

    $dropdown.on("mouseenter", function () {
         $(".defaultli").addClass("active");
          $(".defaultcont").addClass("active show in");
    });
});

$(document).ready(setupTabHover);




    function getNiftyFiftyData() {
        $(window).resize(function () {
            if ($(window).width() <= 1120 && $(window).width() >= 768) {
                clearInterval(loopInterval);
                loopInterval = setInterval(loopNiftyFifty, 3e3);
            } else {
                clearInterval(loopInterval);
                $(".nifty50 .list-inline li:last").show();
                $(".nifty50 .list-inline li:first").css("display", "inline-block");
            }
        });
        $.ajax({
            type: "GET",
            url: "https://liveindexsa.niftyindices.com/jsonfiles/LiveIndicesWatch.json",
            data: { get_param: "data" },
            dataType: "json",
            success: function (data) {
                $("#nifty50Val").text(data.data[0].last);
                var change =
                    data.data[0].last.replace(",", "") -
                    data.data[0].previousClose.replace(",", "");
                change = parseFloat(Math.round(change * 100) / 100).toFixed(2);
                $("#nifty50Change").text(change);
                $("#nifty50Pclose").text(data.data[0].previousClose);
                if (change > 0) {
                    $("#nifty50Change").attr("class", "greenvalue");
                    $("#nifty50Pclose").attr("class", "greenpercentage");
                } else {
                    $("#nifty50Change").attr("class", "redvalue");
                    $("#nifty50Pclose").attr("class", "redpercentage");
                }
            },
            error: function (msg) { },
        });
        if ($(window).width() <= 1024 && $(window).width() >= 768) {
            clearInterval(loopInterval);
            loopInterval = setInterval(loopNiftyFifty, 3e3);
        } else {
            clearInterval(loopInterval);
            $(".nifty50 .list-inline li:last").show();
            $(".nifty50 .list-inline li:first").css("display", "inline-block");
        }
    }
    function loopNiftyFifty() {
        if ($(".nifty50 .list-inline li:last").is(":visible")) {
            $(".nifty50 .list-inline li:last").hide();
            $(".nifty50 .list-inline li:first").show();
        } else {
            $(".nifty50 .list-inline li:last").show();
            $(".nifty50 .list-inline li:first").hide();
        }
    }
    function search() {
        $(".search-btn").click(function (e) {
            e.stopPropagation();
            if ($(window).width() > 767) {
                $(".searchBar").toggleClass("animate-search").focus();
                $(".searchWrap").toggleClass("width100");
            } else {
                $(".searchWrap").toggle();
                $(".searchBar").toggleClass("mob-animate-search").focus();
            }
        });
        $(".searchBar").click(function (e) {
            e.stopPropagation();
        });
        $(document).click(function () {
            if ($(".searchBar").hasClass("animate-search")) {
                $(".searchBar").removeClass("animate-search");
                $(".searchWrap").removeClass("width100");
            }
        });
    }
    $(".navbar-collapse").on("show.bs.collapse", function () {
        if ($(".home, .login_page").length) {
            $(".nifty50").hide();
        }
        $("header").css({ height: "100%" });
    });
    $(".navbar-collapse").on("hidden.bs.collapse", function () {
        if ($(".home, .login_page").length) {
            $(".nifty50").fadeIn();
        }
        $("header").css({ height: "inherit" });
    });
    if ($(".touch").length) {
        var submenu;
        $(".dropdown-submenu a").click(function (e) {
            submenu = $(this).parent().find(".dropdown-menu");
            submenu.toggle();
        });
    }
$(".dropdown-submenu a").click(function (e) {
    submenu = $(this).parent().find(".dropdown-menu");
    submenu.toggle();
}); /*$('.subLinksfooter > h3').click(function(){
	if($(this).hasClass('active')){
		$('.subLinksfooter > h3').removeClass('active');
	}else{
		$(this).addClass('active').parent().siblings().find('h3').removeClass('active');
		$(this).siblings('ul').slideDown().parent().siblings().find('ul').slideUp();
	}
});*/
   
function menuChange() {
    $(".footerLinks").find("li").children("ul").parent().addClass("has_nav");

    if ($(window).width() < 768) {
        // Remove any existing click handlers
        $(".footerLinks").off("click.footerToggle");

        // Bind fresh with a namespace to avoid re-binding
        $(".footerLinks").on("click.footerToggle", function (event) {
            let target = $(event.target);

            if (!target.is("h3")) {
                target = target.closest("h3");
                if (target.length === 0) return;
            }

            const currentItem = target.parent();
            const currentUL = currentItem.children("ul");

            // STOP any ongoing animations before toggling
            $(".footerLinks li ul").stop(true, true);

            const isAlreadyOpen = currentUL.is(":visible");

            // Slide up all others
            $(".footerLinks li.has_nav").not(currentItem).each(function () {
                $(this).removeClass("minus").children("ul").slideUp("fast");
            });

            if (isAlreadyOpen) {
                currentUL.slideUp("slow");
                currentItem.removeClass("minus");
            } else {
                currentUL.slideDown("slow");
                currentItem.addClass("minus");
            }

            event.preventDefault();
        });
    }
}


let resizeTimer;
$(window).on("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
        menuChange();
    }, 200);
});




    $(function () {
        if ($(".primaryNav").length) {
            headerNav();
            getNiftyFiftyData();
        }
        if ($(".tickerContainer").length) {
            getTickerData();
        }
        if ($(".sectoralDistibution").length) {
            initChart();
        }
        if ($(".holidayCalendarSection.holidayFunction").length) {
            holidayCalender();
        }
        if ($(".home").length) {
            offrings();
            indicesSmall();
            var width = $(window).width();
            var file = "https://liveindexsa.niftyindices.com/jsonfiles/wheel.json";
            var widthW;
            if (width > 767) {
                widthW = 645;
                initIndices(widthW, file);
            } else {
                widthW = width - 50;
                file = "https://liveindexsa.niftyindices.com/jsonfiles/wheel_small.json";
                initIndices(widthW, file);
            }
        }
        if ($(".advanceChartingWrap").length) {
           // advanceChart();
            curDate();
        }
        search();
        init();
        if ($(".eventsCarouselContainer").length) {
            readmore();
            if ($(window).width() < 768) {
                eventCarousel();
            } else {
                if ($(".eventsCarousel .item").length > 3) {
                    $(".eventsCarousel .item")
                        .removeClass("col-md-4 col-sm-4")
                        .css("padding", "0 15px");
                    eventCarousel();
                } else {
                    $(".eventsCarousel").removeClass("owl-carousel");
                }
            }
        }
        //if ($(".compareWith").length) {
        //    selectValueChange();
        //}
        if ($(".mediaSection").length) {
            heightAdjust(".mediaSection", false);
        }
        if ($(".holidayCalendarSection").length) {
            heightAdjust(".holidayCalendarSection", false);
        }
        if ($(".contactUsSection").length) {
            heightAdjust(".contactUsSection", false);
        }
        if ($(".careersHolder").length) {
            heightAdjust(".careersHolder", false);
        }
        if ($(".boardBaseIndices").length) {
            heightAdjust(".boardBaseIndices", false);
        }
        if ($(".contactUsSection").length) {
            formValidation();
        }
        if ($("#advanceChart").length) {
            advanceChart();
        }
        if ($(".calendar").length) {
            historicalData();
        }
        if ($(".chartTimeTabsWrap").length) {
            selectAdapt();
        }
        if ($(".rangeCalendar").length) {
            curDate();
            rangeCalendar();
        }
        if ($(".bookmarkLi").length) {
            bookmark();
        }
        if ($(".faqsWrap").length) {
            accordianArrowAnimate();
        }
        if ($(".indexCommittee").length) {
            AboutTab();
            $(".mCustomScrollbar").mCustomScrollbar();
        }
        if ($(".monthlyReportsSec").length) {
            $(".reportDate").outerHeight($(".dailyUpdates").outerHeight());
        }
        $(".heatmap2").hide();
        $("#switchchange").change(function () {
            if ($("#switchchange").is(":checked")) {
                $(".heatmap1").hide();
                $(".heatmap2").show();
            } else {
                $(".heatmap1").show();
                $(".heatmap2").hide();
            }
        });
        if ($(".btn-select").length) {
            $(".btn-select .mCustomScrollbar").mCustomScrollbar({
                callbacks: {
                    onScroll: function () {
                        $(this).parent(".btn-select").addClass("active");
                    },
                    onSelectorChange: function () {
                        console.log("Scrollbars updated");
                    },
                },
            });
        }

        if ($(window).width() > 991 && $(".niftyInfoCont").length) {

            $(".niftyInfo .niftyInfoCont").css("overflow-y", "scroll");

            $(".niftyInfoCont").mCustomScrollbar({ scrollbarPosition: "outside" });

        }

        if ($(window).width() > 991 && $(".NiftyInfoCont").length) {

            $(".NiftyInfo .NiftyInfoCont").css("overflow-y", "scroll");

            $(".NiftyInfoCont").mCustomScrollbar();

        }

        if ($(window).width() > 991 && $(".NiftyInfoCont1").length) {

            $(".NiftyInfoCont1").mCustomScrollbar({ scrollbarPosition: "inside" });

        }
        //if ($(window).width() > 991 && $(".niftyInfoCont").length) {
        //       $(".niftyInfoCont").mCustomScrollbar({ scrollbarPosition: "outside" });
        //   }

        //    if ($(window).width() > 991 && $(".NiftyInfoCont").length) {
        //      $(".NiftyInfoCont").mCustomScrollbar();
        //  }
        //  if ($(window).width() > 991 && $(".NiftyInfoCont1").length) {
        //      $(".NiftyInfoCont1").mCustomScrollbar({ scrollbarPosition: "inside" });
        //  }

        if ($(".dailyReportsSec").length) {
            heightAdjust(".dailyReportsSec", true);
        }
        if ($(".offlineclass").length) {
            heightAdjust(".top-gainers-row", true);
        }
        //$('body').append('<div class="overlay"></div>')
        $("body").css({ overflow: "hidden" }); /*Tutorial js start here*/
        if ($(".tutorial").length) {
            tutsIntroSlider();
            readMoreLess();
            tutsAccordian();
        }
        if ($(".indicesBox").length) {
            $(".indicesPoints").mCustomScrollbar();
        }
        globalIndexSlider();
    });
    $(window).resize(function () {
        if ($(".more-nifty-row").length) {
            heightAdjust(".more-nifty-row", false);
        }
        if ($(".nifty-row").length) {
            heightAdjust(".nifty-row", true);
        }
        if ($(".contactUsSection").length) {
            heightAdjust(".contactUsSection", false);
        }
        if ($(".boardBaseIndices").length) {
            heightAdjust(".boardBaseIndices", false);
        }
    });
    $(window).on("load", function () {
        //$('.overlay').hide();
        $("body").css({ overflowX: "hidden", overflowY: "scroll" });
        setTimeout(function () {
            if ($(".home").length) {
                banner();
            }
        }, 500);
        setTimeout(function () {
            if ($(".home").length) {
                $(".overlay1").hide();
            }
        }, 500);
    });
    function init() {
        $(".btn-select").each(function (e) {
            var value = $(this).find("ul li.selected").html();
            if (value !== undefined) {
                $(this).find(".btn-select-input").val(value);
                $(this).find(".btn-select-value").html(value);
            }
        });
        $(".btn-select").click(function (e) {
            e.preventDefault();
            e.stopPropagation();
            var ul = $(this).find("ul");
            if ($(this).hasClass("active")) {
                if (ul.find("li").is(e.target)) {
                    var target = $(e.target);
                    target.addClass("selected").siblings().removeClass("selected");
                    var value = target.html();
                    $(this).find(".btn-select-input").val(value);
                    $(this).find(".btn-select-value").html(value);
                }
                $(this).removeClass("active");
            } else {
                $(".btn-select")
                    .not(this)
                    .each(function () {
                        $(this).removeClass("active").find("ul").hide();
                    });
                $(this).addClass("active");
                ul.slideDown(300, function () {
                    scrollcustom();
                });
            }
        });
        $(".btn-select ul li").on("click", function (e) {
            $(".btn-select ul").hide();
        });
        $(document).on("click", ".btn-select ul", function (e) {
            e.stopPropagation();
        });
        $(document).on("click", function (e) {
            var target = $(e.target).closest(".btn-select");
            if (!target.length) {
                $(".btn-select").removeClass("active").find("ul").hide();
            }
        });
    }
    function scrollcustom() {
        // $('ul.mCustomScrollbar').mCustomScrollbar('scrollTo', $('ul.mCustomScrollbar').find('.mCSB_container').find('li.selected'));
        var topPos = $(".mCustomScrollbar")
            .find(".mCSB_container")
            .find("li.selected");
        setTimeout(function () {
            // $("ul.mCustomScrollbar").mCustomScrollbar("scrollTo", topPos);
            if ($("#ddlchartindexs").length) {
                $("ul.mCustomScrollbar").mCustomScrollbar(
                    "scrollTo",
                    $("#ddlchartindexs").find(".mCSB_container").find("li.selected")
                );
            } else {
                $("ul.mCustomScrollbar").mCustomScrollbar("scrollTo", topPos);
            }
        }, 100);
    }
    function selectAdapt() {
        if ($(window).width() < 1200) {
            $(".chartTimeTabsWrap .adaptive-dropdown").each(function (e) {
                var value = $(this).find("ul li.selected ").html();
                if (value !== undefined) {
                    $(this).find(".btn-select-input").val(value);
                    $(this).find(".btn-select-value").html(value);
                }
            });
            $(".chartTimeTabsWrap .adaptive-dropdown").on("click", function (e) {
                e.preventDefault();
                var ul = $(this).find("ul");
                if ($(this).hasClass("active")) {
                    if (ul.find("li").is(e.target)) {
                        var target = $(e.target);
                        target.addClass("selected").siblings().removeClass("selected");
                        var value = target.html();
                        $(this).find(".btn-select-input").val(value);
                        $(this).find(".btn-select-value").html(value);
                    }
                    // ul.hide();
                    $(this).removeClass("active");
                } else {
                    $(".chartTimeTabsWrap .adaptive-dropdown")
                        .not(this)
                        .each(function () {
                            $(this).removeClass("active").find("ul").hide();
                        });
                    ul.slideDown(300);
                    $(this).addClass("active");
                }
            });
            $(".chartTimeTabsWrap .adaptive-dropdown ul li").on("click", function (e) {
                $(".chartTimeTabsWrap .adaptive-dropdown ul").hide();
            });
            $(document).on(
                "click",
                ".chartTimeTabsWrap .adaptive-dropdown ul",
                function (e) {
                    e.stopPropagation();
                }
            );
            $(document).on("click", function (e) {
                var target = $(e.target).closest(".adaptive-dropdown");
                if (!target.length) {
                    $(".chartTimeTabsWrap .adaptive-dropdown")
                        .removeClass("active")
                        .find("ul")
                        .hide();
                }
            });
        }
    }
    //======== For columns with equal heights=================
    function heightAdjust(refDiv, isStatic) {
        var maxHeight = 0;
        $(refDiv)
            .find(".eq-height")
            .each(function (index) {
                if (isStatic) {
                    if ($(this).height() > maxHeight) {
                        maxHeight = $(this).height();
                    }
                } else {
                    if ($(this).outerHeight() > maxHeight) {
                        maxHeight = $(this).outerHeight();
                    }
                }
            });
        if ($(window).width() > 991) {
            if (isStatic) {
                $(refDiv).find(".eq-height").height(maxHeight);
            } else {
                $(refDiv)
                    .find(".eq-height")
                    .css({ "min-height": maxHeight + "px" });
            }
        } else {
            $(refDiv).find(".eq-height").removeAttr("style");
        }
    }
    function eventCarousel() {
        var owl = $(".eventsCarousel");
        owl.owlCarousel({
            items: 1, //10 items above 1000px browser width
            itemsDesktop: [1e3, 5], //5 items between 1000px and 901px
            itemsDesktopSmall: [900, 3], // 3 items betweem 900px and 601px
            itemsTablet: [600, 1], //2 items between 600 and 0;
            itemsMobile: false, // itemsMobile disabled - inherit from itemsTablet option
            touchDrag: true,
            mouseDrag: true,
            responsive: { 0: { items: 1 }, 768: { items: 3 } },
        });
    }
    function eventPopUp() {
        var owl1 = $(".owl-event-gallery");
        owl1.owlCarousel({
            items: 1, //10 items above 1000px browser width
            itemsDesktop: [1e3, 1], //5 items between 1000px and 901px
            itemsDesktopSmall: [900, 1], // 3 items betweem 900px and 601px
            itemsTablet: [600, 1], //2 items between 600 and 0;
            itemsMobile: false, // itemsMobile disabled - inherit from itemsTablet option
            touchDrag: true,
            mouseDrag: true,
            nav: true,
            navText: ['<span class="prevOwl"></span>', '<span class="nextOwl"></span>'],
        });
    }
    function readmore() {
        $(document).on("click", ".readMore", function (e) {
            e.preventDefault();
            $(".eventPopUp").fadeIn();
            eventPopUp();
            if ($(window).height() < 775) {
                var a = $(".eventPopUp .box").height($(window).height() - 100);
            }
        });
        $(document).on("click", ".eventPopUp , .closePopup", function (e) {
            $(".eventPopUp").fadeOut();
        });
        $(document).on("click", ".eventPopUp .box", function (e) {
            e.stopPropagation();
        });
    }
    function bookmark() {
        $(".bookmarkLi").click(function () {
            if (window.sidebar) {
                // Mozilla Firefox Bookmark
                window.sidebar.addPanel(location.href, document.title, "");
            } else if (window.external && "AddFavorite" in window.external) {
                // IE Favorite
                window.external.AddFavorite(location.href, document.title);
            } else if (window.opera && window.print) {
                // Opera Hotlist
                this.title = document.title;
                return true;
            } else {
            }
        });
    }
    function accordianArrowAnimate() {
        $(".collapse")
            .on("shown.bs.collapse", function () {
                $(this).parent().find(".panel-title a").addClass("collapsedin");
            })
            .on("hidden.bs.collapse", function () {
                $(this).parent().find(".panel-title a").removeClass("collapsedin");
            });
    }

    function AboutTab() {

        $(".ETFTab").tabCollapse({
            tabsClass: "d-none d-sm-flex",
            accordionClass: "d-sm-block d-block",
        });
        $(".committeeTab").tabCollapse({
            tabsClass: "d-none d-sm-flex",
            accordionClass: "d-sm-block d-block ",
        });
        $(document).on(
            "shown.bs.collapse shown.bs.tab",
            ".panel-collapse, a[data-toggle='tab']",
            function (e) {
                $(this)
                    .parents(".panel-default")
                    .siblings(".panel-default")
                    .find(".panel-collapse")
                    .removeClass("in");
            }
        );
    }

    /*
    function AboutTab() {
        function switchTabAccordion() {
            const isMobile = window.innerWidth < 768;
            const $tabContainer = $('.ETFTab');
            const $tabs = $tabContainer.find('.nav-tabs');
            const $panes = $tabContainer.find('.tab-pane');
    
            if (isMobile) {
                // Convert tabs to accordion
                $tabs.addClass('d-none');
                $panes.each(function () {
                    const paneId = $(this).attr('id');
                    const $header = $('<div class="accordion-item"><h2 class="accordion-header">' +
                        '<button class="accordion-button collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#collapse-' + paneId + '">' +
                        $('a[href="#' + paneId + '"]').text() +
                        '</button></h2>' +
                        '<div id="collapse-' + paneId + '" class="accordion-collapse collapse" data-bs-parent="#accordionETFTab">' +
                        '<div class="accordion-body">' + $(this).html() + '</div>' +
                        '</div></div>');
                    $(this).replaceWith($header);
                });
    
                $tabContainer.append('<div class="accordion" id="accordionETFTab">' + $tabContainer.find('.accordion-item').get().map(item => item.outerHTML).join('') + '</div>');
            }
            //else {
                // Reset to tab view
              //  location.reload(); // Quick and safe fallback to reload the original tab layout
            //}
        }
    
        switchTabAccordion();
        window.addEventListener('resize', switchTabAccordion);
    }*/


    function holidayCalender() {
        var disabledDays = $("#Text1abc").val().split(",");
        var currentTime = new Date();
        // First Date Of the month
        var startDateFrom = new Date(
            currentTime.getFullYear(),
            currentTime.getMonth(),
            1
        );
        // Last Date Of the Month
        var startDateTo = new Date(
            currentTime.getFullYear(),
            currentTime.getMonth() + 1,
            0
        );
        $(
            "#upComingHolidaysDate .ui-datepicker .ui-datepicker-next span, .ui-datepicker .ui-datepicker-prev span"
        ).css("display", "none");
        $("#upComingHolidaysDate").datepicker({
            hideIfNoPrevNext: true,
            minDate: startDateFrom,
            maxDate: startDateTo,
            dateFormat: "yy-mm-dd",
            beforeShowDay: function (date) {
                var m = date.getMonth(),
                    d = date.getDate(),
                    y = date.getFullYear();
                for (i = 0; i < disabledDays.length; i++) {
                    if ($.inArray(y + "-" + (m + 1) + "-" + d, disabledDays) != -1) {
                        //return [false];
                        return [true, "ui-state-active", ""];
                    }
                }
                return [true];
		$("#Text1abc").val("");
            },
        });
    } /*Tutorials start here*/
    function tutsIntroSlider() {
        $("#indiceBox").owlCarousel({
            autoplay: false,
            nav: false,
            slideBy: 3,
            dot: true,
            loop: false,
            items: 3,
            responsive: { 0: { items: 1 }, 767: { items: 2 }, 1e3: { items: 3 } },
        });
    }
    function readMoreLess() {
        var xyz = $(".indexText").outerHeight(true);
        $(".tutsLink").click(function (e) {
            e.preventDefault();
            var text = $(this).text();
            if (text == "Read More") {
                $(this).prev(".indexText").css({ height: xyz, overflow: "inherit" });
                $(this).text(text.replace("Read More", "Read Less"));
            } else {
                $(this).prev(".indexText").css({ height: xyz, overflow: "hidden" });
                $(this).text(text.replace("Read Less", "Read More"));
            }
        });
    }
    function tutsAccordian() {
        $(".accordianText").hide();
        $(".accordianText:first").show();
        $(".accord h3, .accord span").on("click", function () {
            if ($(this).parent().hasClass("current")) {
                $(this).parent().removeClass("current");
                $(this).parent().find(".accordianText").slideUp(500);
            } else {
                $(".accordianText").slideUp(400);
                $(".accord h3").parent().removeClass("current");
                $(this).parent().addClass("current");
                $(this).parent().find(".accordianText").slideDown(400);
            }
        });
    } /*Tutorials end here*/
    // tooltip js code start here
    $(document).ready(function () {
        // $('.toolTipBox span').tooltip();
        $('[data-toggle="tooltip"]').tooltip({ trigger: "hover" });
    });
    // tooltip js code end here
    // globalIndex slider js code start here
    function globalIndexSlider() {
        $(".globalIndexSlider").owlCarousel({
            autoplay: false,
            loop: true,
            items: 4,
            nav: true,
            dots: false,
            responsive: { 0: { items: 1 }, 767: { items: 2 }, 1e3: { items: 4 } },
        });
    }

    $(window).on("load", function () {
        $("#ddltrhr  li").click(function (e) {
            e.stopPropagation();
            $("#selectedtable").text($(this).text());
        });
    });

    $(document).ready(function () {
        $("#sfsearchSubWrap").on("click", function () {
            $(this).toggle(); // Hide the search icon
            $("#search-input").toggle(); // Show the input box
            $("#search-input").focus(); // Optional: Focus the input box when shown
        });

        $("#searchTextBox").on("blur", function () {
            $(this).toggle(); // Hide the input box
            $("sfsearchSubWrap").toggle(); // Show the search icon
        });
    });

    $(document).ready(function () {
        // Initially hide the search textbox
        $('#searchTextBox').hide();

        // On click of the search icon
        $('#sfsearchSubWrap').on('click', function () {
            $('#sfsearchSubWrap').hide(); // Hide the search icon
            $('#searchTextBox').show(); // Show the search input box
            $('#searchTextBox input').focus(); // Focus the input box
        });

        // On blur of the input box
        $('#searchTextBox input').on('blur', function () {
            $('#searchTextBox').hide(); // Hide the search input box
            $('#sfsearchSubWrap').show(); // Show the search icon
        });
    });


    var SearchText;

    function handle(e) {
        13 === e.keyCode && $("#searchTextBox .sfsearch") && SiteSearch($("#searchTextBox .sfsearch").val())
    }

    function SiteSearch(e) {
        $("#searchTextBox .sfsearch").val("");
        if (/<(.|\n)*?>/g.test(SearchText)) return alert("HTML Tag are not allowed"), !1;
        // window.location.href = "/search?indexCatalogue=BOISearch&searchQuery=" + e + "&wordsMode=AllWords"
        window.location.href = "/search?indexCatalogue=iisl-search-&searchQuery=" + e + "&wordsMode=0"
    }
    $(document).ready(function () {
        $("#searchTextBox .sfsearch").on('keypress', function (e) {
            if (e.which === 13) { // Check if the pressed key is "Enter" (Enter key code is 13)
                e.preventDefault(); // Prevent the default action (form submission, etc.)
                e.stopPropagation(); // Prevent the event from bubbling up
                if ($("#searchTextBox .sfsearch").val() !== "") {
                    SiteSearch(SearchText = $("#searchTextBox .sfsearch").val());
                }
            }
        });

    });

    $(document).ready(function () {
        $("#searchTextBox .sfsearch").on('keypress', function (e) {
            if (e.which === 13) { // Check if the pressed key is "Enter" (Enter key code is 13)
                e.preventDefault(); // Prevent the default action (form submission, etc.)
                e.stopPropagation(); // Prevent the event from bubbling up
                if ($("#searchTextBox .sfsearch").val() !== "") {
                    SiteSearch(SearchText = $("#searchTextBox .sfsearch").val());
                }
            }
        });

    });

    $(document).ready(function () {
        document.getElementById("header_T6A11B4E7002_Col00").classList.add("container")
    });

    $(document).ready(function () {
        $("#searchmobile input").hide();
        $(".search-btn").click(function () {
            // Toggle the input box visibility
            $("#searchmobile input").toggle();
        });

        // Optional: Click outside the input box to close it and show the search icon again
        $(document).click(function (event) {
            if (!$(event.target).closest('#searchmobile, .search-btn').length) {
                if ($("#searchmobile input").is(":visible")) {
                    $("#searchmobile input").hide();
                    $(".search-btn").show();
                }
            }
        });
    });



    $(window).on('load', function () {

        // Navbar toggle open/close
        $(document).on('click', '.navbar-toggle', function () {
            if ($(window).width() <= 768) {
                const isActive = $(this).hasClass('active');

                // Reset all
                $('.navbar-toggle').removeClass('active');
                $('.collapse.navbar-collapse').removeClass('open');

                // Toggle based on current state
                if (!isActive) {
                    $(this).addClass('active');
                    $('.collapse.navbar-collapse').addClass('open');
                }

                $('body').toggleClass('noScroll')
            }
        });

        // Dropdown toggle inside navbar
        $(document).on('click', '.dropdown-toggle', function (e) {
            if ($(window).width() <= 768) {
                e.stopPropagation(); // Prevent click bubbling

                const $dropdownMenu = $(this).siblings('.dropdown-menu');
                const isShown = $dropdownMenu.hasClass('show');

                // Reset all
                $('.dropdown-toggle').removeClass('active');
                $('.dropdown-menu').removeClass('show');

                // Toggle based on current state
                if (!isShown) {
                    $(this).addClass('active');
                    $dropdownMenu.addClass('show');
                }
            }
        });

        // Optional: Click outside to close dropdowns
        $(document).on('click', function () {
            if ($(window).width() <= 768) {
                $('.dropdown-toggle').removeClass('active');
                $('.dropdown-menu').removeClass('show');
            }
        });

    });


    $(document).ready(function () {

        function initializeTabsOrAccordion() {
            var isMobile = window.innerWidth <= 768;

            $('.customTab').each(function () {
                var $customTab = $(this);

                if (!isMobile) {
                    // Desktop - Tab behavior
                    $customTab.find('.tab-pane').hide();
                    $customTab.find('.nav-tabs .nav-link').removeClass('active');

                    // Show first tab
                    var $firstTab = $customTab.find('.nav-tabs .nav-link').first();
                    var firstTarget = $firstTab.attr('href');
                    $customTab.find(firstTarget).show();
                    $firstTab.addClass('active');

                    // Tab click behavior
                    $customTab.find('.nav-tabs .nav-link').off('click').on('click', function (e) {
                        e.preventDefault();
                        var target = $(this).attr('href');
                        $customTab.find('.tab-pane').hide();
                        $customTab.find(target).fadeIn();
                        $customTab.find('.nav-tabs .nav-link').removeClass('active');
                        $(this).addClass('active');
                    });

                    // Disable accordion clicks
                    $customTab.find('.tab-content > a').off('click').removeClass('active');

                } else {
                    // Mobile - Accordion behavior
                    $customTab.find('.tab-pane').hide();
                    $customTab.find('.tab-content > a').removeClass('active');

                    // Show first tab
                    var $firstTab = $customTab.find('.nav-tabs .nav-link').first();
                    var firstTarget = $firstTab.attr('href');
                    $customTab.find(firstTarget).show();
                    $firstTab.addClass('active');

                    $customTab.find('.tab-content > a').off('click').on('click', function (e) {
                        e.preventDefault();

                        var $this = $(this);
                        var target = $this.attr('href');
                        var $targetPane = $customTab.find(target);

                        if ($targetPane.is(':visible')) {
                            $targetPane.slideUp();
                            $this.removeClass('active');
                        } else {
                            $customTab.find('.tab-pane').slideUp();
                            $customTab.find('.tab-content > a').removeClass('active');

                            $targetPane.slideDown();
                            $this.addClass('active');
                        }
                    });

                    // Disable tab clicks
                    $customTab.find('.nav-tabs .nav-link').off('click');
                }
            });
        }

        initializeTabsOrAccordion();

        // Re-run on resize to handle layout change
        $(window).on('resize', function () {
            initializeTabsOrAccordion();
        });
    });



    document.addEventListener('DOMContentLoaded', function () {
        const buttons = document.querySelectorAll('.accordion-button');

        buttons.forEach(button => {
            button.addEventListener('click', function () {
                const isActive = button.classList.contains('active');

                // Close all
                document.querySelectorAll('.accordion-button').forEach(btn => btn.classList.remove('active'));
                document.querySelectorAll('.accordion-collapse').forEach(panel => {
                    panel.style.maxHeight = null;
                });

                // If not active, open it
                if (!isActive) {
                    button.classList.add('active');
                    const panel = button.closest('.accordion-item').querySelector('.accordion-collapse');
                    panel.style.maxHeight = panel.scrollHeight + "px";
                }
            });
        });
    });




    //$(document).ready(function () {
    //    $('.subLinksfooter > h3').click(function () {

    //        let $this = $(this);

    //        let $ul = $this.siblings('ul');

    //        if ($this.hasClass('active')) {

    //            $this.removeClass('active');

    //            $ul.slideUp();

    //        } else {

    //            $('.subLinksfooter > h3').removeClass('active');

    //            $('.subLinksfooter ul').slideUp();

    //            $this.addClass('active');

    //            $ul.slideDown();

    //        }

    //    });
    //    // your toggle code here

    //});

$(document).ready(function () {
    $('.subLinksfooter > h3').click(function () {
        let $this = $(this);
        let $li = $this.closest('li');
        let $ul = $this.siblings('ul');

        if ($this.hasClass('active')) {
            // Close current
            $this.removeClass('active');
            $li.removeClass('active');
            $ul.stop(true, true).slideUp();
        } else {
            // Close others
            $('.subLinksfooter > h3.active').each(function () {
                $(this).removeClass('active');
                $(this).closest('li').removeClass('active');
                $(this).siblings('ul').stop(true, true).slideUp();
            });

            // Open current
            $this.addClass('active');
            $li.addClass('active');
            $ul.stop(true, true).slideDown();
        }
    });
});




